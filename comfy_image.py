# ComfyUI Image Generation
# Dan Jackson, 2026.

# Based on information from: https://medium.com/@next.trail.tech/how-to-use-comfyui-api-with-python-a-complete-guide-f786da157d37

# Install: ComfyUI - https://comfyui.org/
# pip install pillow websockets

import sys
import os
import io
import datetime
import random
import uuid
import json
import urllib.request
import urllib.parse

from websockets.sync.client import connect
from PIL import Image

# Default values
default_server_address = "localhost:8188"  # "localhost:8000" "localhost:8188" 
default_prompt_file = 'default.json'

# Supported subset of JSONPath: single-element access only, e.g.
#   $.store.book[0].title    $['store']['book'][0]['title']    $['store'].book[0].title
# The initial root '$' may be omitted.  Unsupported JSONPath syntax raises a ValueError:
#   '..' recursive descent, '*' wildcard, '[start:end]' slices, '[a,b]' unions, '[?(...)]' filters, '[(...)]' scripts.
_JSON_PATH_ESCAPES = {'"': '"', "'": "'", '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}

def _is_name_char(c):
    return c.isascii() and (c.isalnum() or c == '_') or ord(c) >= 0x80

def parse_json_path(path):
    """Parse a JSONPath (supported subset) into a list of segments: str for member names, int for array indices."""
    if not isinstance(path, str):
        raise TypeError(f"JSONPath must be a string, not {type(path).__name__}")
    original = path
    def error(message, pos):
        return ValueError(f"Invalid JSONPath {original!r} at position {pos}: {message}")
    # Normalize the optional root
    if path.startswith('$'):
        offset = 0
    elif path.startswith('[') or path.startswith('.'):
        path = '$' + path
        offset = -1
    else:
        path = '$.' + path
        offset = -2
    segments = []
    n = len(path)
    i = 1
    while i < n:
        c = path[i]
        if c == '.':
            i += 1
            if i < n and path[i] == '.':
                raise error("recursive descent '..' is not supported", i - 1 + offset)
            if i < n and path[i] == '*':
                raise error("wildcard '*' is not supported", i + offset)
            start = i
            while i < n and _is_name_char(path[i]):
                i += 1
            if i == start:
                raise error("expected a member name after '.'", i + offset)
            segments.append(path[start:i])
        elif c == '[':
            i += 1
            while i < n and path[i] in ' \t\n\r':
                i += 1
            if i >= n:
                raise error("unterminated '['", i + offset)
            c = path[i]
            if c == '*':
                raise error("wildcard '*' is not supported", i + offset)
            elif c == '?':
                raise error("filter expressions '[?(...)]' are not supported", i + offset)
            elif c == '(':
                raise error("script expressions '[(...)]' are not supported", i + offset)
            elif c == ':':
                raise error("slices '[start:end]' are not supported", i + offset)
            elif c in '\'"':
                quote = c
                i += 1
                chars = []
                while True:
                    if i >= n:
                        raise error("unterminated string", i + offset)
                    c = path[i]
                    if c == quote:
                        i += 1
                        break
                    if c == '\\':
                        i += 1
                        if i >= n:
                            raise error("unterminated escape sequence", i + offset)
                        e = path[i]
                        if e in _JSON_PATH_ESCAPES:
                            chars.append(_JSON_PATH_ESCAPES[e])
                            i += 1
                        elif e == 'u':
                            hex_digits = path[i + 1:i + 5]
                            if len(hex_digits) != 4 or not all(h in '0123456789abcdefABCDEF' for h in hex_digits):
                                raise error("invalid \\u escape sequence", i + offset)
                            chars.append(chr(int(hex_digits, 16)))
                            i += 5
                        else:
                            raise error(f"invalid escape sequence '\\{e}'", i + offset)
                    else:
                        chars.append(c)
                        i += 1
                # Combine any UTF-16 surrogate pairs from \u escapes
                segments.append(''.join(chars).encode('utf-16', 'surrogatepass').decode('utf-16'))
            elif c == '-' or c.isdigit():
                start = i
                if c == '-':
                    i += 1
                while i < n and path[i].isdigit():
                    i += 1
                digits = path[start:i]
                if digits in ('', '-'):
                    raise error("expected an array index", i + offset)
                segments.append(int(digits))
            else:
                raise error(f"unexpected character {c!r} in '[...]'", i + offset)
            while i < n and path[i] in ' \t\n\r':
                i += 1
            if i >= n:
                raise error("unterminated '['", i + offset)
            c = path[i]
            if c == ':':
                raise error("slices '[start:end]' are not supported", i + offset)
            elif c == ',':
                raise error("multiple elements '[a,b,...]' are not supported", i + offset)
            elif c != ']':
                raise error(f"expected ']' but found {c!r}", i + offset)
            i += 1
        else:
            raise error(f"unexpected character {c!r}", i + offset)
    return segments

def _json_path_step(d, segment, path, create=False):
    """Validate a single step, returning the normalized key/index for the container `d`."""
    if isinstance(segment, int):
        if not isinstance(d, list):
            raise ValueError(f"JSONPath {path!r}: index [{segment}] used on a non-array ({type(d).__name__})")
        if not -len(d) <= segment < len(d):
            raise IndexError(f"JSONPath {path!r}: index [{segment}] out of range (length {len(d)})")
        return segment
    if not isinstance(d, dict):
        raise ValueError(f"JSONPath {path!r}: member {segment!r} used on a non-object ({type(d).__name__})")
    if not create and segment not in d:
        raise KeyError(f"JSONPath {path!r}: member {segment!r} not found")
    return segment

def get_json_path(data, path):
    """Return the value at the JSONPath in data."""
    d = data
    for segment in parse_json_path(path):
        d = d[_json_path_step(d, segment, path)]
    return d

def set_json_path(data, path, value):
    """Set the value at the JSONPath in data (a final object member is created if it does not exist)."""
    segments = parse_json_path(path)
    if not segments:
        raise ValueError(f"JSONPath {path!r}: cannot set the root element")
    d = data
    for segment in segments[:-1]:
        d = d[_json_path_step(d, segment, path)]
    d[_json_path_step(d, segments[-1], path, create=True)] = value

# Generate images via ComfyUI
def generate_image(inputs = None, server_address=default_server_address, prompt_file=default_prompt_file, paths=None, verbose=False):
    # If inputs is a string, assume only the prompt is given
    if isinstance(inputs, str):
        inputs = {'text': inputs}

    # If paths is a string, assume only the prompt path is given
    if isinstance(paths, str):
        paths = {'text': paths}

    # Read JSON prompt
    with open(prompt_file, 'r') as f:
        data = json.load(f)

    # Load path mappings if not already provided
    if paths is None:
        prompt_paths_file = prompt_file.rsplit('.', 1)[0] + '.paths.json'
        if os.path.exists(prompt_paths_file):
            with open(prompt_paths_file, 'r') as f:
                paths = json.load(f)

    # Set specified inputs
    if inputs is not None:
        for key in inputs:
            if key.startswith('$'):
                # Key is a JSONPath used directly
                path = key
            elif paths is None:
                raise ValueError(f"No paths were provided, and input '{key}' is not a JSONPath (keys beginning with '$' are used as a JSONPath directly)")
            elif key not in paths:
                raise ValueError(f"Path for input '{key}' was not found in paths")
            else:
                path = paths[key]
            set_json_path(data, path, inputs[key])

    # Generate a unique client ID
    client_id = str(uuid.uuid4())

    websocket_url = f"ws://{server_address}/ws?clientId={client_id}"
    with connect(websocket_url) as ws:

        # Queue prompt
        p = {"prompt": data, "client_id": client_id}
        data = json.dumps(p).encode('utf-8')
        req = urllib.request.Request(f"http://{server_address}/prompt", data=data)
        queued_prompt = json.loads(urllib.request.urlopen(req).read())
        prompt_id = queued_prompt['prompt_id']

        # Monitor Execution Status
        while True:
            out = ws.recv()
            if isinstance(out, str):
                message = json.loads(out)
                if message['type'] == 'executing':
                    data = message['data']
                    if data['node'] is None and data['prompt_id'] == prompt_id:
                        break  # Execution complete
            else:
                # Binary data (preview images)
                continue

        # Get history
        with urllib.request.urlopen(f"http://{server_address}/history/{prompt_id}") as response:
            history_data = json.loads(response.read())
        history = history_data[prompt_id]

        # Get images
        def get_image(filename, subfolder, folder_type):
            data = {"filename": filename, "subfolder": subfolder, "type": folder_type}
            url_values = urllib.parse.urlencode(data)
            with urllib.request.urlopen(f"http://{server_address}/view?{url_values}") as response:
                return response.read()

        output_images = {}
        for node_id in history['outputs']:
            node_output = history['outputs'][node_id]
            images_output = []
            if 'images' in node_output:
                for image in node_output['images']:
                    image_data = get_image(image['filename'], image['subfolder'], image['type'])
                    images_output.append(image_data)
            output_images[node_id] = images_output

        # Process the generated images
        prefix = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f-") + f"{random.randint(0, 999999):06d}"
        image_files = []
        for node_id in output_images:
            for image_data in output_images[node_id]:
                # Convert bytes to PIL Image
                image = Image.open(io.BytesIO(image_data))
                # Process image as needed
                image_filename = f"output_{prefix}_{node_id}.png"
                image.save(image_filename)
                image_files.append(image_filename)

    return image_files


if __name__ == "__main__":
    verbose = False
    prompt_text = None
    prompt_file = default_prompt_file

    i = 1
    while i < len(sys.argv):
        arg = sys.argv[i]
        i += 1

        if arg == '--verbose' or arg == '-v':
            verbose = True
        elif arg == '--file' or arg == '-f':
            prompt_file = sys.argv[i]
            i += 1
        elif arg == '--':
            prompt_text = ' '.join(sys.argv[sys.argv.index(arg) + 1:])
            break
        elif arg.startswith('-'):
            # Error
            raise ValueError(f"Unknown command line argument: {arg}")
        else:
            # Add to prompt text
            if prompt_text is None:
                prompt_text = arg
            else:
                prompt_text += ' ' + arg

    if verbose:
        print("PROMPT:", prompt_text, file=sys.stderr)
    inputs = {
        'text': prompt_text,
        'seed': random.randint(0, 2**32 - 1),
    }
    image_files = generate_image(inputs, prompt_file=prompt_file, verbose=verbose)
    if verbose:
        print("IMAGES:", image_files, file=sys.stderr)
    for image_file in image_files:
        print(image_file)
