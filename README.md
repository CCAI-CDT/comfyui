# Image generation with Comfy UI


## Configuring Comfy UI

1. Download and install *ComfyUI* from: [comfy.org/download](https://comfy.org/download/)
2. Download a template and model (e.g. `default`).
3. In *ComfyUI*, enable *Dev Mode*: *Settings* / *Comfy* / *Dev Mode* (enables exporting workflows in `.json` API format)
4. Export your workflow from *ComfyUI*: *File* / *Export (API)*, save as the template name (e.g. `default.json`).
5. If you want to call it directly from a web page: Click the top-centre *ComfyUI* instance button, ensure your *ComfyUI* instance is chosen, *Startup Args*, *Startup Arguments*, append `--enable-cors-header *`, and click *Restart to apply changes* / *Restart*.
6. In order to change parts of the template in your application, you need to specify the paths to those parts.  An input whose key begins with `$` is used directly as a single-element subset of [JSONPath](https://www.rfc-editor.org/rfc/rfc9535).  Alternatively, you can create a `*.paths.json` file to specify short aliases for the paths.  


## Using: Python

Setup:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install pillow websockets
```

Usage:

```bash
source .venv/bin/activate
python comfy_image.py -f default.json "A beautiful landscape with mountains and a river"
```


## Using: JavaScript

Web page (to be able to directly choose the preset workflows, run a local web server, e.g. `python3 -m http.server` or `npx serve`):

* [comfy_image.html](./comfy_image.html)

Usage:

```bash
node comfy_image.mjs -f default.json "A beautiful landscape with mountains and a river"
```
