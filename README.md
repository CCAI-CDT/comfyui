# Image generation with Comfy UI

## Comfy UI

1. Download and install *ComfyUI* from: [comfy.org/download](https://comfy.org/download/)
2. Download a template and model (e.g. `default`).
3. Export your workflow from *ComfyUI*: *File* / *Export (API)*, save as the template name (e.g. `default.json`).
4. You may need to create a `*.paths.json` file to specify the parts of the template you want to be able to modify.


## Python

Setup:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install pillow websockets
```

Usage (ensure *Comfy UI* server is running):

```bash
source .venv/bin/activate
python comfy_image.py "A beautiful landscape with mountains and a river"
```


## JavaScript

Usage (ensure *Comfy UI* server is running):

```bash
node comfy_image.mjs "A beautiful landscape with mountains and a river"
```
