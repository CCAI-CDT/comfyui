# Image generation with Comfy UI


## Configuring Comfy UI

1. Download and install *ComfyUI* from: [comfy.org/download](https://comfy.org/download/)
2. Download a template and model (e.g. `default`).
3. In *ComfyUI*, enable *Dev Mode*: *Settings* / *Comfy* / *Dev Mode* (enables exporting workflows in `.json` API format)
4. Export your workflow from *ComfyUI*: *File* / *Export (API)*, save as the template name (e.g. `default.json`).
5. If you want to call it directly from a web page: Click the top-centre *ComfyUI* instance button, ensure your *ComfyUI* instance is chosen, *Startup Args*, *Startup Arguments*, append `--enable-cors-header *`, and click *Restart to apply changes* / *Restart*.
6. Inputs (such as the prompt `text` and `seed`) are located in the workflow by [paths](#input-paths): the defaults cover common workflows, and you can override them for your own.


## Using: Python

Setup:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt  # pip install pillow websockets
```

Usage:

```bash
source .venv/bin/activate
python comfy_image.py -f default.json "A beautiful landscape with mountains and a river"
python comfy_image.py -f image-to-image.json -i input.png "A beautiful landscape with mountains and a river"
python comfy_image.py -w -f default.json "A beautiful landscape"  # -w: return images over the WebSocket, not saved on the server
```

As a library (installs the `comfy_image` module, its dependencies, and a `comfy_image` command):

```bash
pip install git+https://github.com/CCAI-CDT/comfyui
```

In one call (load the workflow, upload any image inputs, set the inputs, generate and save):

```python
from comfy_image import ComfyUI

image_files = ComfyUI.generate({'text': "A beautiful landscape", 'seed': 1234}, prompt_file='my-workflow.json')  # [{'node_id', 'index', 'filename'}]
```

Or step by step:

```python
prompt_data = ComfyUI.load_prompt('my-workflow.json')
comfy = ComfyUI(ComfyUI.DEFAULT_SERVER_ADDRESS, prompt_data)
data = comfy.prepare_prompt({'text': "A beautiful landscape", 'seed': 1234})  # Upload any image data inputs, then return a copy of the workflow with the inputs set
image_results = comfy.generate_image(data)  # [{'node_id', 'index', 'data': bytes}]
image_files = ComfyUI.save_images(image_results)  # [{'node_id', 'index', 'filename'}]
```

The API matches the [JavaScript](#using-javascript) one, with `snake_case` names (see [API](#api)).


## Using: JavaScript

Web page (to be able to directly choose the preset workflows, run a local web server, e.g. `python3 -m http.server` or `npx serve`):

* [comfy_image.html](./comfy_image.html)

The page returns images over the WebSocket (see [Output images](#output-images)), so they are not saved on the server.  For workflows with an input image, *Camera* uses the camera instead of a fixed image: it generates continuously (each time the previous generation completes) until *Clear* is pressed, and *Pause*/*Play* pauses and resumes it (*Shift*+click to generate one image and stay paused).  Camera frames are uploaded under one name (`input/comfy_image/camera.jpg`, overwritten each time).  The camera needs a secure context (`http://localhost` or `https`).

Usage:

```bash
node comfy_image.mjs -f default.json "A beautiful landscape with mountains and a river"
node comfy_image.mjs -f image-to-image.json -i input.png "A beautiful landscape with mountains and a river"
node comfy_image.mjs -w -f default.json "A beautiful landscape"  # -w: return images over the WebSocket, not saved on the server
```

As a library (Node.js 22.18 or later; installs the `comfy_image` module and command):

```bash
npm i github:CCAI-CDT/comfyui
```

In one call (Node.js only: load the workflow, upload any image inputs, set the inputs, generate and save):

```javascript
import ComfyUI from 'comfy_image';

const imageFiles = await ComfyUI.generate({ text: "A beautiful landscape", seed: 1234 }, { promptFile: 'my-workflow.json' });  // [{ node_id, index, filename }]
```

Or step by step:

```javascript
const promptData = await ComfyUI.loadPrompt('my-workflow.json');
const comfy = new ComfyUI(ComfyUI.DEFAULT_SERVER_ADDRESS, promptData);
const data = await comfy.preparePrompt({ text: "A beautiful landscape", seed: 1234 });  // Upload any image data inputs, then return a copy of the workflow with the inputs set
const imageResults = await comfy.generateImage(data);  // [{ node_id, index, data: ArrayBuffer }]
const imageFiles = await ComfyUI.saveImages(imageResults);  // [{ node_id, index, filename }] (Node.js only)
```

In a browser, get a URL to display an image result (or any image data) with `ComfyUI.imageUrl()`:

```javascript
const url = await ComfyUI.imageUrl(imageResults[0]);  // Object URL ('blob:...'): release with URL.revokeObjectURL(url) when done
document.querySelector('img').src = url;
const dataUrl = await ComfyUI.imageUrl(imageResults[0], true);  // Encoded data URL ('data:image/png;base64,...')
```

The example workflows (`*.json`) are not included in either package: pass your own workflow file (the command defaults to `default.json` in the current directory).


## API

The same `ComfyUI` class in both languages (JavaScript `camelCase` / Python `snake_case`; network methods are `async` in JavaScript, and take an optional trailing `verbose`):

| JavaScript | Python | Description |
|---|---|---|
| `DEFAULT_SERVER_ADDRESS`, `DEFAULT_PROMPT_FILE`, `UPLOAD_SUBFOLDER`, `DEFAULT_PATHS`, `WEBSOCKET_OUTPUT_NODE`, `WEBSOCKET_OUTPUT_REPLACES` | *(same)* | Class constants |
| `ComfyUI.generate(inputs, { promptFile, serverAddress, paths, verbose, websocketOutput })` | `ComfyUI.generate(inputs, prompt_file=, server_address=, paths=, verbose=, websocket_output=)` | One call: load, prepare, generate and save |
| `ComfyUI.loadPrompt(file)` | `ComfyUI.load_prompt(file)` | Read and parse a workflow file |
| `ComfyUI.parsePrompt(contents)`, `ComfyUI.parsePaths(contents)` | `ComfyUI.parse_prompt(contents)`, `ComfyUI.parse_paths(contents)` | Parse JSON text |
| `ComfyUI.resolvePath(data, path)`, `getPath(data, path)`, `setPath(data, path, value)` | `ComfyUI.resolve_path(...)`, `get_path(...)`, `set_path(...)` | [Paths](#input-paths) |
| `ComfyUI.patchWebsocketOutput(data)` | `ComfyUI.patch_websocket_output(data)` | Swap image-saving nodes for `SaveImageWebsocket`, in place ([Output images](#output-images)) |
| `ComfyUI.isImageData(value)` | `ComfyUI.is_image_data(value)` | Whether a value is image data to upload |
| `new ComfyUI(serverAddress, promptData, paths, websocketOutput)` | `ComfyUI(server_address, prompt_data, paths=None, websocket_output=False)` | A workflow on a server |
| `comfy.pathFor(key)`, `comfy.getValue(key)` | `comfy.path_for(key)`, `comfy.get_value(key)` | Look up an input name in the workflow |
| `comfy.uploadImage(image, verbose, filename)` | `comfy.upload_image(image, verbose, filename=None)` | Upload image data (optionally under a fixed name), returning its filename |
| `comfy.uploadImageInputs(inputs)` | `comfy.upload_image_inputs(inputs)` | Copy of the inputs, with image data uploaded |
| `comfy.completePrompt(inputs)` | `comfy.complete_prompt(inputs)` | Copy of the workflow with the inputs set, patched if `websocketOutput` (no network) |
| `comfy.preparePrompt(inputs)` | `comfy.prepare_prompt(inputs)` | Upload, then complete |
| `comfy.generateImage(data)` | `comfy.generate_image(data)` | Run a workflow, returning `[{ node_id, index, data }]` |
| `ComfyUI.saveImages(imageResults)` | `ComfyUI.save_images(image_results)` | Save to files (Node.js only), returning `[{ node_id, index, filename }]` |
| `ComfyUI.fetchFile(file, text)`, `ComfyUI.imageUrl(image)` | — | JavaScript only: read a file (browser or Node.js); an image URL to display |


## Input paths

Each input name (e.g. `text`) is looked up by a *path* through the workflow's nodes, rather than by fixed node ids, so the same names work across workflows.

* A path is a list of steps separated by `/`, e.g. `KSampler/positive/text`.
* Each step can list alternative names separated by `|`, and all of them are matched, e.g. `KSampler|SamplerCustom/seed|noise_seed`.
* The first step matches nodes by their node id, their title (`_meta.title`, which you can set in *ComfyUI*), or their `class_type`.
* Each following step is the name of an input of the node(s) matched so far.  For every step except the last, the input must be a link to another node (`["<node id>", <output index>]`), and the lookup follows that link to the linked node.
* The last step is the input whose value is read or set.  If that input is a link (wired to another node), it is not matched.
* A path can also be an array of paths, tried in order: the first one that matches anything is used.  This is useful where nodes may be chained differently, e.g. with an extra node between the sampler and the prompt.

Setting a value sets it at every match (e.g. the seed of both a base and a refiner sampler), and fails with an error if there are no matches.  Getting a value returns the first match, or `undefined` (JavaScript) or `None` (Python) if there are none.  Inputs are only looked up when a value is set or got.

The default paths (`ComfyUI.DEFAULT_PATHS`) are:

| Name            | Default path |
|-----------------|--------------|
| `text`          | `KSampler\|KSamplerAdvanced\|SamplerCustom\|CFGGuider\|BasicGuider/positive\|conditioning/text`, or via one intermediate node, e.g. `FluxGuidance` |
| `negative_text` | `KSampler\|KSamplerAdvanced\|SamplerCustom\|CFGGuider/negative/text`, or via one intermediate node |
| `seed`          | `KSampler\|KSamplerAdvanced\|SamplerCustom\|RandomNoise/seed\|noise_seed` |
| `denoise`       | `KSampler\|BasicScheduler\|SDTurboScheduler/denoise` |
| `width`         | `EmptyLatentImage\|EmptySD3LatentImage\|ResizeImageMaskNode/width\|resize_type.width` |
| `height`        | `EmptyLatentImage\|EmptySD3LatentImage\|ResizeImageMaskNode/height\|resize_type.height` |
| `image`         | `LoadImage/image` |

To override paths, pass a `paths` object by input name: these replace the defaults for those names (a `null`/`None` value disables a default).  An input name that is not in the paths is itself used as a path, so any value can be set directly, e.g. `{"KSampler/steps": 20}`.

JavaScript:

```javascript
const comfy = new ComfyUI(serverAddress, promptData, { text: "Positive/text" });
const data = comfy.completePrompt({ text: "A beautiful landscape", "KSampler/steps": 20 });
const seed = comfy.getValue('seed');
```

Python:

```python
comfy = ComfyUI(server_address, prompt_data, {'text': "Positive/text"})
data = comfy.complete_prompt({'text': "A beautiful landscape", 'KSampler/steps': 20})
seed = comfy.get_value('seed')
```

Names containing `/` or `|` cannot be used in a path.  Match such nodes by their node id instead, or rename their title.


## Input images

The standard *Load Image* node only takes the name of a file in the *ComfyUI* `input` folder.  If an input value is image data (Python: `bytes` or a PIL `Image`; JavaScript: `ArrayBuffer`, typed array, `Blob` or `File`), it is first uploaded to the `input/comfy_image/` folder (via `/upload/image`, named by content hash so repeated uploads overwrite) and the value is replaced by the uploaded filename.  The default `image` path sets the *Load Image* node's `image` input.  A string value is used as-is, as the name of an existing file in the `input` folder.

`prepare_prompt()` / `preparePrompt()` and `ComfyUI.generate()` do this automatically.  `complete_prompt()` / `completePrompt()` does not use the network, so it gives an error for image data: upload it first with `upload_image_inputs()` / `uploadImageInputs()`.


## Output images

By default, output nodes such as *Save Image* write their images to the server's `output` folder (*Preview Image* writes to its `temp` folder), and the images are fetched from there after the workflow runs.  The ComfyUI API cannot delete these files.

Instead, a *Save Image (Websocket)* node (`SaveImageWebsocket`, included with ComfyUI as `custom_nodes/websocket_image_save.py`) sends its images over the WebSocket connection, and nothing is saved on the server.  `generate_image()` / `generateImage()` collects these images (along with any saved by other output nodes), so a workflow that already has a `SaveImageWebsocket` node works without changes.

To use it with an existing workflow, set `websocket_output` / `websocketOutput`: prepared prompts then have every `SaveImage` and `PreviewImage` node replaced by a `SaveImageWebsocket` node (using `ComfyUI.patch_websocket_output()` / `ComfyUI.patchWebsocketOutput()`, which you can also call on any prompt data yourself):

```javascript
const comfy = new ComfyUI(ComfyUI.DEFAULT_SERVER_ADDRESS, promptData, null, true);
const imageResults = await comfy.generateImage(await comfy.preparePrompt({ text: "A beautiful landscape" }));  // Not saved on the server
```

```python
comfy = ComfyUI(ComfyUI.DEFAULT_SERVER_ADDRESS, prompt_data, websocket_output=True)
image_results = comfy.generate_image(comfy.prepare_prompt({'text': "A beautiful landscape"}))  # Not saved on the server
```

WebSocket images carry no workflow metadata, and are only sent to the client that queued the prompt (they cannot be fetched later).
