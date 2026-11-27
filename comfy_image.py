# ComfyUI Image Generation
# Dan Jackson, 2026.

# Based on information from: https://medium.com/@next.trail.tech/how-to-use-comfyui-api-with-python-a-complete-guide-f786da157d37

# Install: ComfyUI - https://comfyui.org/
# pip install -r requirements.txt   (pillow, websockets)

import sys
import io
import datetime
import random
import uuid
import json
import hashlib
import urllib.request
import urllib.parse

from websockets.sync.client import connect
from PIL import Image


def _parse_path(path):
    """Split a path string into segments, each a list of alternative names."""
    if not isinstance(path, str):
        raise TypeError(f"Path must be a string (or a list of strings), not {type(path).__name__}")
    segments = [[name.strip() for name in segment.split('|')] for segment in path.split('/')]
    if len(segments) < 2 or any(name == '' for names in segments for name in names):
        raise ValueError(f"Invalid path {path!r}: expected 'node/input', with non-empty names (see README)")
    return segments

def _is_link(data, value):
    """Whether a value is a link to another node's output: [node_id, output_index]."""
    return (isinstance(value, list) and len(value) == 2 and isinstance(value[0], str)
            and isinstance(value[1], int) and not isinstance(value[1], bool) and value[0] in data)

def _js_key_order(obj):
    """Keys of a dict in JavaScript property order: integer-like keys ascending, then other keys in insertion order."""
    def is_index(key):
        return isinstance(key, str) and key.isdigit() and (key == '0' or not key.startswith('0')) and int(key) < 2**32 - 1
    index_keys = sorted((k for k in obj if is_index(k)), key=int)
    return index_keys + [k for k in obj if not is_index(k)]

def _parse_json(contents, what):
    """Parse JSON text (or pass through already-parsed data): empty or missing contents result in None."""
    if contents is None:
        return None
    if not isinstance(contents, (str, bytes, bytearray)):
        return contents
    if isinstance(contents, (bytes, bytearray)):
        contents = contents.decode('utf-8')
    if contents.strip() == '':
        return None
    try:
        return json.loads(contents)
    except json.JSONDecodeError as e:
        raise ValueError(f"Invalid {what} JSON: {e}") from None

def _image_extension(data):
    """Determine an image file extension from its data (defaults to '.png')."""
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return '.png'
    if data[:3] == b'\xff\xd8\xff':
        return '.jpg'
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return '.gif'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return '.webp'
    return '.png'


class ComfyUI:

    DEFAULT_SERVER_ADDRESS = "localhost:8188"  # "localhost:8000" "localhost:8188"
    DEFAULT_PROMPT_FILE = 'default.json'
    UPLOAD_SUBFOLDER = 'comfy_image'  # Subfolder of the ComfyUI 'input' folder that input images are uploaded to

    # Default paths for the input names (see README for the path syntax)
    DEFAULT_PATHS = {
        'text': [
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider/positive|conditioning/text",
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider/positive|conditioning/positive|conditioning/text",  # via one intermediate node
        ],
        'negative_text': [
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider/negative/text",
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider/negative/negative|conditioning/text",  # via one intermediate node
        ],
        'seed': "KSampler|KSamplerAdvanced|SamplerCustom|RandomNoise/seed|noise_seed",
        'denoise': "KSampler|BasicScheduler|SDTurboScheduler/denoise",
        'width': "EmptyLatentImage|EmptySD3LatentImage|ResizeImageMaskNode/width|resize_type.width",
        'height': "EmptyLatentImage|EmptySD3LatentImage|ResizeImageMaskNode/height|resize_type.height",
        'image': "LoadImage/image",
    }

    def __init__(self, server_address=None, prompt_data=None, paths=None):
        """paths: optional overrides of DEFAULT_PATHS, by input name (a None value disables a default)."""
        self.server_address = server_address or ComfyUI.DEFAULT_SERVER_ADDRESS
        self.prompt_data = prompt_data
        self.paths = paths

    # --- Loading workflows ---

    @staticmethod
    def load_prompt(prompt_file):
        """Read and parse a prompt (API-format workflow) JSON file."""
        with open(prompt_file, 'r', encoding='utf-8') as f:
            prompt_data = ComfyUI.parse_prompt(f.read())
        if prompt_data is None:
            raise ValueError(f"No prompt data in '{prompt_file}'")
        return prompt_data

    @staticmethod
    def parse_prompt(contents):
        """Parse prompt contents: JSON text, or already-parsed data (empty or missing contents result in None)."""
        return _parse_json(contents, 'prompt')

    @staticmethod
    def parse_paths(contents):
        """Parse path overrides: JSON text, or already-parsed data (empty or missing contents result in None)."""
        return _parse_json(contents, 'paths')

    # --- Paths ---

    @staticmethod
    def resolve_path(data, path):
        """Resolve a path to its matching locations: a list of (inputs dict, input name).
        A path is a string, or a list of strings tried in order (the first that matches anything is used)."""
        for alternative in (path if isinstance(path, (list, tuple)) else [path]):
            segments = _parse_path(alternative)
            # First segment: match the node id, title or class type (same node order as the JavaScript version)
            first = segments[0]
            node_ids = []
            for node_id in _js_key_order(data):
                node = data[node_id]
                if isinstance(node, dict):
                    meta = node.get('_meta')
                    title = meta.get('title') if isinstance(meta, dict) else None
                    if any(name in (node_id, title, node.get('class_type')) for name in first):
                        node_ids.append(node_id)
            # Middle segments: follow links from the named inputs
            for names in segments[1:-1]:
                next_ids = []
                for node_id in node_ids:
                    inputs = data[node_id].get('inputs')
                    if not isinstance(inputs, dict):
                        continue
                    for name in names:
                        value = inputs.get(name)
                        if _is_link(data, value) and value[0] not in next_ids:
                            next_ids.append(value[0])
                node_ids = next_ids
            # Last segment: the named (non-link) inputs
            matches = []
            for node_id in node_ids:
                inputs = data[node_id].get('inputs')
                if not isinstance(inputs, dict):
                    continue
                for name in segments[-1]:
                    if name in inputs and not _is_link(data, inputs[name]):
                        matches.append((inputs, name))
            if matches:
                return matches
        return []

    @staticmethod
    def get_path(data, path):
        """Return the value at the first match of the path (None if none)."""
        matches = ComfyUI.resolve_path(data, path)
        if not matches:
            return None
        inputs, name = matches[0]
        return inputs[name]

    @staticmethod
    def set_path(data, path, value):
        """Set the value at every match of the path, returning the number of matches (an error if none)."""
        matches = ComfyUI.resolve_path(data, path)
        if not matches:
            raise KeyError(f"Path {path!r} did not match any (non-linked) node input.")
        for inputs, name in matches:
            inputs[name] = value
        return len(matches)

    def path_for(self, key):
        """The path for an input name: from the overrides, then the defaults, otherwise the name is used as a path itself."""
        if self.paths is not None and key in self.paths:
            return self.paths[key]
        return ComfyUI.DEFAULT_PATHS.get(key, key)

    def get_value(self, key):
        """Return the workflow's current value for an input name (None if not found)."""
        path = self.path_for(key)
        return None if path is None else ComfyUI.get_path(self.prompt_data, path)

    # --- Inputs ---

    @staticmethod
    def is_image_data(value):
        """Whether an input value is image data to be uploaded (rather than, e.g., a string filename already on the server)."""
        return isinstance(value, (bytes, bytearray, memoryview, Image.Image))

    def upload_image(self, image, verbose=False):
        """Upload image data (bytes or a PIL Image) to the ComfyUI 'input' folder, returning the name to use for a LoadImage node."""
        if isinstance(image, Image.Image):
            buffer = io.BytesIO()
            image.save(buffer, format='PNG')
            data = buffer.getvalue()
        else:
            data = bytes(image)
        # Name by content hash, so that re-uploading the same image overwrites the previous copy
        filename = hashlib.sha256(data).hexdigest()[:16] + _image_extension(data)
        boundary = uuid.uuid4().hex
        def field(name, value):
            return f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode('utf-8')
        body = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{filename}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode('utf-8')
            + data + b'\r\n'
            + field('type', 'input')
            + field('subfolder', ComfyUI.UPLOAD_SUBFOLDER)
            + field('overwrite', 'true')
            + f'--{boundary}--\r\n'.encode('utf-8')
        )
        if verbose:
            print("UPLOADING:", filename, len(data), "bytes", file=sys.stderr)
        req = urllib.request.Request(f"http://{self.server_address}/upload/image", data=body, headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
        with urllib.request.urlopen(req) as response:
            result = json.loads(response.read())
        name = f"{result['subfolder']}/{result['name']}" if result.get('subfolder') else result['name']
        if verbose:
            print("UPLOADED:", name, file=sys.stderr)
        return name

    def upload_image_inputs(self, inputs, verbose=False):
        """Return a copy of the inputs, with any image data values uploaded and replaced by the uploaded filename."""
        if not isinstance(inputs, dict):
            return inputs
        return {key: self.upload_image(value, verbose) if ComfyUI.is_image_data(value) else value for key, value in inputs.items()}

    def complete_prompt(self, inputs):
        """Return a copy of the prompt data with the inputs set (each at every match of its path).
        Image data inputs must first be uploaded with upload_image_inputs() (or use prepare_prompt())."""
        # If inputs is a string, assume only the prompt is given
        if isinstance(inputs, str):
            inputs = {'text': inputs}
        data = json.loads(json.dumps(self.prompt_data))
        for key, value in (inputs or {}).items():
            if ComfyUI.is_image_data(value):
                raise ValueError(f"Input '{key}' is image data: upload it first with upload_image_inputs() (or use prepare_prompt())")
            path = self.path_for(key)
            if path is None:
                raise KeyError(f"Input '{key}' has its path disabled.")
            try:
                ComfyUI.set_path(data, path, value)
            except (KeyError, ValueError, TypeError) as e:
                raise type(e)(f"Input '{key}': {e.args[0]}") from None
        return data

    def prepare_prompt(self, inputs, verbose=False):
        """Upload any image data inputs, then return a copy of the prompt data with the inputs set."""
        return self.complete_prompt(self.upload_image_inputs(inputs, verbose))

    # --- Generating ---

    def generate_image(self, data, verbose=False):
        """Queue the prompt data and wait for it to run, returning the output images: a list of {node_id, index, data: bytes}."""
        server_address = self.server_address

        # Generate a unique client ID
        client_id = str(uuid.uuid4())

        websocket_url = f"ws://{server_address}/ws?clientId={client_id}"
        if verbose:
            print("CONNECTING:", websocket_url, file=sys.stderr)
        with connect(websocket_url) as ws:

            # Queue prompt
            prompt_url = f"http://{server_address}/prompt"
            if verbose:
                print("PROMPTING:", prompt_url, file=sys.stderr)
            body = json.dumps({"prompt": data, "client_id": client_id}).encode('utf-8')
            req = urllib.request.Request(prompt_url, data=body, headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(req) as response:
                queued_prompt = json.loads(response.read())
            prompt_id = queued_prompt['prompt_id']
            if verbose:
                print("PROMPT-ID:", prompt_id, file=sys.stderr)

            # Monitor Execution Status
            while True:
                out = ws.recv()
                if isinstance(out, str):
                    message = json.loads(out)
                    if message['type'] == 'executing':
                        message_data = message['data']
                        if message_data['node'] is None and message_data['prompt_id'] == prompt_id:
                            break  # Execution complete
                else:
                    # Binary data (preview images)
                    continue
            if verbose:
                print("EXECUTION-COMPLETE:", prompt_id, file=sys.stderr)

        # Get history
        with urllib.request.urlopen(f"http://{server_address}/history/{prompt_id}") as response:
            history = json.loads(response.read())[prompt_id]

        # Get images
        def get_image(filename, subfolder, folder_type):
            url_values = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": folder_type})
            with urllib.request.urlopen(f"http://{server_address}/view?{url_values}") as response:
                return response.read()

        image_results = []
        for node_id, node_output in history['outputs'].items():
            for index, image in enumerate(node_output.get('images', [])):
                image_results.append({
                    'node_id': node_id,
                    'index': index,
                    'data': get_image(image['filename'], image['subfolder'], image['type']),
                })

        if verbose:
            print("...FINISHED", file=sys.stderr)
        return image_results

    @staticmethod
    def save_images(image_results):
        """Save image results to files in the current folder, returning a list of {node_id, index, filename}."""
        prefix = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f-") + f"{random.randint(0, 999999):06d}"
        image_files = []
        for image in image_results:
            image_filename = f"output_{prefix}_{image['node_id']}_{image['index']}.png"
            with open(image_filename, 'wb') as f:
                f.write(image['data'])
            image_files.append({
                'node_id': image['node_id'],
                'index': image['index'],
                'filename': image_filename,
            })
        return image_files

    @staticmethod
    def generate(inputs=None, prompt_file=DEFAULT_PROMPT_FILE, server_address=DEFAULT_SERVER_ADDRESS, paths=None, verbose=False):
        """Generate images from a prompt file in one call: load, upload any image inputs, set the inputs, generate and save.
        Returns the saved files: a list of {node_id, index, filename}."""
        comfy = ComfyUI(server_address, ComfyUI.load_prompt(prompt_file), paths)
        data = comfy.prepare_prompt(inputs, verbose)
        if verbose:
            print("GENERATING...", file=sys.stderr)
        image_results = comfy.generate_image(data, verbose)
        return ComfyUI.save_images(image_results)


def main(argv=None):
    """Command-line interface: generate images, printing the output file details (as JSON lines)."""
    if argv is None:
        argv = sys.argv
    verbose = False
    prompt_text = None
    prompt_file = ComfyUI.DEFAULT_PROMPT_FILE
    image_file = None
    denoise = None

    i = 1
    while i < len(argv):
        arg = argv[i]
        i += 1

        if arg == '--verbose' or arg == '-v':
            verbose = True
        elif arg == '--file' or arg == '-f':
            prompt_file = argv[i]
            i += 1
        elif arg == '--image' or arg == '-i':
            image_file = argv[i]
            i += 1
        elif arg == '--denoise' or arg == '-d':
            denoise = float(argv[i])
            i += 1
        elif arg == '--':
            prompt_text = ' '.join(argv[i:])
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
        'seed': random.randint(0, 2**32 - 1),
    }
    if prompt_text is not None:  # otherwise keep the workflow's prompt
        inputs['text'] = prompt_text
    if denoise is not None:
        inputs['denoise'] = denoise
    if image_file is not None:
        with open(image_file, 'rb') as f:
            inputs['image'] = f.read()
    image_files = ComfyUI.generate(inputs, prompt_file=prompt_file, verbose=verbose)
    if verbose:
        print("IMAGES:", image_files, file=sys.stderr)
    for image_file in image_files:
        print(json.dumps(image_file))


if __name__ == "__main__":
    main()
