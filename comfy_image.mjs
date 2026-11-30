#!/usr/bin/env node
// ComfyUI Image Generation
// Dan Jackson, 2026.

class ComfyUI {

    static DEFAULT_SERVER_ADDRESS = "localhost:8188";  // "localhost:8000" "localhost:8188" 
    static DEFAULT_PROMPT_FILE = "default.json";
    static UPLOAD_SUBFOLDER = "comfy_image";  // Subfolder of the ComfyUI 'input' folder that input images are uploaded to

    // Default paths for the input names (see README for the path syntax)
    static DEFAULT_PATHS = {
        text: [
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider/positive|conditioning/text",
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider|BasicGuider/positive|conditioning/positive|conditioning/text",  // via one intermediate node
        ],
        negative_text: [
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider/negative/text",
            "KSampler|KSamplerAdvanced|SamplerCustom|CFGGuider/negative/negative|conditioning/text",  // via one intermediate node
        ],
        seed: "KSampler|KSamplerAdvanced|SamplerCustom|RandomNoise/seed|noise_seed",
        denoise: "KSampler|BasicScheduler|SDTurboScheduler/denoise",
        width: "EmptyLatentImage|EmptySD3LatentImage|ResizeImageMaskNode/width|resize_type.width",
        height: "EmptyLatentImage|EmptySD3LatentImage|ResizeImageMaskNode/height|resize_type.height",
        image: "LoadImage/image",
    };

    // WebSocket output: images from this node type are sent over the WebSocket (not saved on the server)
    static WEBSOCKET_OUTPUT_NODE = "SaveImageWebsocket";
    static WEBSOCKET_OUTPUT_REPLACES = ["SaveImage", "PreviewImage"];  // Node types replaced by patchWebsocketOutput()

    // paths: optional overrides of DEFAULT_PATHS, by input name (a null value disables a default)
    // websocketOutput: patch prepared prompts so that images are returned over the WebSocket, not saved on the server
    constructor(serverAddress, promptData, paths = null, websocketOutput = false) {
        this.serverAddress = serverAddress || ComfyUI.DEFAULT_SERVER_ADDRESS;
        this.promptData = promptData;
        this.paths = paths;
        this.websocketOutput = websocketOutput;
    }

    // Browser uses fetch API, otherwise use filesystem
    static async fetchFile(filename, text = true, optional = false) {
        let result = null;
        if (filename) {
            if (typeof document !== "undefined") {
                try {
                    const response = await fetch(filename);
                    if (!response.ok) {
                        if (optional && response.status === 404) return null;
                        console.error(`Failed to fetch file '${filename}': ${response.status} ${response.statusText}`);
                        return null;
                    }
                    if (text) {
                        result = await response.text();
                    } else {
                        result = await response.arrayBuffer();
                    }
                } catch (err) {
                    console.error(`Error fetching file '${filename}':`, err);
                    return null;
                }
            } else {
                const fs = await import('node:fs');
                try {
                    if (text) {
                        result = await fs.promises.readFile(filename, 'utf-8');
                    } else {
                        result = await fs.promises.readFile(filename, null);
                        if (result instanceof Buffer) {
                            result = result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
                        }
                    }
                } catch (err) {
                    if (optional && err.code === 'ENOENT') return null;
                    console.error(`Error reading file '${filename}':`, err);
                    return null;
                }
            }
        }
        return result;
    }

    // Read and parse a prompt (API-format workflow) JSON file
    static async loadPrompt(promptFile) {
        const contents = await ComfyUI.fetchFile(promptFile);
        if (contents === null) throw new Error(`Could not read prompt file '${promptFile}'`);
        const promptData = ComfyUI.parsePrompt(contents);
        if (promptData === null) throw new Error(`No prompt data in '${promptFile}'`);
        return promptData;
    }

    // Parse JSON text (or pass through already-parsed data): empty or missing contents result in null
    static #parseJson(contents, what) {
        if (contents === null || contents === undefined) return null;
        if (typeof contents !== 'string') return contents;
        if (contents.trim() === '') return null;
        try {
            return JSON.parse(contents);
        } catch (err) {
            throw new SyntaxError(`Invalid ${what} JSON: ${err.message}`);
        }
    }

    // Parse prompt contents: JSON text, or already-parsed data (empty or missing contents result in null)
    static parsePrompt(contents) {
        return ComfyUI.#parseJson(contents, 'prompt');
    }

    // Parse path overrides: JSON text, or already-parsed data (empty or missing contents result in null)
    static parsePaths(contents) {
        return ComfyUI.#parseJson(contents, 'paths');
    }

    // Split a path string into segments, each a list of alternative names
    static #parsePath(path) {
        if (typeof path !== 'string') {
            throw new TypeError(`Path must be a string (or an array of strings), not ${path === null ? 'null' : typeof path}`);
        }
        const segments = path.split('/').map((segment) => segment.split('|').map((name) => name.trim()));
        if (segments.length < 2 || segments.some((names) => names.some((name) => name === ''))) {
            throw new SyntaxError(`Invalid path '${path}': expected 'node/input', with non-empty names (see README)`);
        }
        return segments;
    }

    // Whether a value is a link to another node's output: [nodeId, outputIndex]
    static #isLink(data, value) {
        return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && Number.isInteger(value[1]) && Object.hasOwn(data, value[0]);
    }

    // Resolve a path to its matching locations: a list of [inputs object, input name].
    // A path is a string, or an array of strings tried in order (the first that matches anything is used).
    static resolvePath(data, path) {
        for (const alternative of Array.isArray(path) ? path : [path]) {
            const segments = ComfyUI.#parsePath(alternative);
            // First segment: match the node id, title or class type
            const first = segments[0];
            let nodeIds = Object.keys(data).filter((id) => {
                const node = data[id];
                return node !== null && typeof node === 'object' && first.some((name) => name === id || name === node._meta?.title || name === node.class_type);
            });
            // Middle segments: follow links from the named inputs
            for (const names of segments.slice(1, -1)) {
                const next = [];
                for (const id of nodeIds) {
                    const inputs = data[id].inputs ?? {};
                    for (const name of names) {
                        const value = Object.hasOwn(inputs, name) ? inputs[name] : undefined;
                        if (ComfyUI.#isLink(data, value) && !next.includes(value[0])) next.push(value[0]);
                    }
                }
                nodeIds = next;
            }
            // Last segment: the named (non-link) inputs
            const matches = [];
            for (const id of nodeIds) {
                const inputs = data[id].inputs;
                if (inputs === null || typeof inputs !== 'object') continue;
                for (const name of segments[segments.length - 1]) {
                    if (Object.hasOwn(inputs, name) && !ComfyUI.#isLink(data, inputs[name])) matches.push([inputs, name]);
                }
            }
            if (matches.length > 0) return matches;
        }
        return [];
    }

    // Return the value at the first match of the path (undefined if none)
    static getPath(data, path) {
        const matches = ComfyUI.resolvePath(data, path);
        return matches.length > 0 ? matches[0][0][matches[0][1]] : undefined;
    }

    // Set the value at every match of the path, returning the number of matches (an error if none)
    static setPath(data, path, value) {
        const matches = ComfyUI.resolvePath(data, path);
        if (matches.length === 0) {
            throw new Error(`Path ${JSON.stringify(path)} did not match any (non-linked) node input.`);
        }
        for (const [inputs, name] of matches) {
            inputs[name] = value;
        }
        return matches.length;
    }

    // The path for an input name: from the overrides, then the defaults, otherwise the name is used as a path itself
    pathFor(key) {
        if (this.paths !== undefined && this.paths !== null && Object.hasOwn(this.paths, key)) return this.paths[key];
        if (Object.hasOwn(ComfyUI.DEFAULT_PATHS, key)) return ComfyUI.DEFAULT_PATHS[key];
        return key;
    }

    // Return the workflow's current value for an input name (undefined if not found)
    getValue(key) {
        const path = this.pathFor(key);
        return path === null ? undefined : ComfyUI.getPath(this.promptData, path);
    }

    // Replace the image-saving nodes (SaveImage, PreviewImage) in prompt data, in place, with SaveImageWebsocket nodes,
    // so that their images are returned over the WebSocket rather than saved on the server. Returns the number replaced.
    static patchWebsocketOutput(data) {
        let count = 0;
        for (const node of Object.values(data)) {
            if (node !== null && typeof node === 'object' && ComfyUI.WEBSOCKET_OUTPUT_REPLACES.includes(node.class_type)) {
                const inputs = node.inputs;
                if (inputs !== null && typeof inputs === 'object' && Object.hasOwn(inputs, 'images')) {
                    node.class_type = ComfyUI.WEBSOCKET_OUTPUT_NODE;
                    node.inputs = { images: inputs.images };
                    count++;
                }
            }
        }
        return count;
    }

    // Whether an input value is image data to be uploaded (rather than, e.g., a string filename already on the server)
    static isImageData(value) {
        return value instanceof ArrayBuffer || ArrayBuffer.isView(value) || (typeof Blob !== 'undefined' && value instanceof Blob);
    }

    // Determine an image file type from its data (defaults to PNG)
    static #imageType(bytes) {
        const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
        if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { extension: '.png', mimeType: 'image/png' };
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return { extension: '.jpg', mimeType: 'image/jpeg' };
        if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return { extension: '.gif', mimeType: 'image/gif' };
        if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { extension: '.webp', mimeType: 'image/webp' };
        return { extension: '.png', mimeType: 'image/png' };
    }

    // Image data (ArrayBuffer, typed array, Blob or File) as a Uint8Array
    static async #imageBytes(imageData) {
        if (typeof Blob !== 'undefined' && imageData instanceof Blob) {
            return new Uint8Array(await imageData.arrayBuffer());
        } else if (ArrayBuffer.isView(imageData)) {
            return new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength);
        } else if (imageData instanceof ArrayBuffer) {
            return new Uint8Array(imageData);
        }
        throw new TypeError('Image data must be an ArrayBuffer, typed array, Blob or File');
    }

    // Return a URL for an image, e.g. for an <img> element's src.
    // image: a result from generateImage() ({ data }), or image data (ArrayBuffer, typed array, Blob or File).
    // By default, an object URL for a Blob ('blob:...'): release it with URL.revokeObjectURL() when no longer needed.
    // Otherwise, with dataUrl true, an encoded data URL ('data:image/png;base64,...'), which needs no releasing.
    static async imageUrl(image, dataUrl = false) {
        const imageData = image !== null && typeof image === 'object' && !ComfyUI.isImageData(image) ? image.data : image;
        const bytes = await ComfyUI.#imageBytes(imageData);
        const { mimeType } = ComfyUI.#imageType(bytes);
        if (!dataUrl) {
            return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
        }
        let base64;
        if (typeof Uint8Array.prototype.toBase64 === 'function') {
            base64 = bytes.toBase64();
        } else if (typeof Buffer !== 'undefined') {
            base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
        } else {
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            }
            base64 = btoa(binary);
        }
        return `data:${mimeType};base64,${base64}`;
    }

    // Name by content hash (where available), so that re-uploading the same image overwrites the previous copy
    static async #imageName(bytes) {
        let name;
        if (globalThis.crypto?.subtle) {
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            name = Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
        } else {
            name = Date.now().toString(16) + '-' + Math.floor(Math.random() * 2**32).toString(16).padStart(8, '0');
        }
        return name + ComfyUI.#imageType(bytes).extension;
    }

    // Upload image data (ArrayBuffer, typed array, Blob or File) to the ComfyUI 'input' folder, returning the name to use for a LoadImage node
    // filename: optional name to upload as (overwriting any previous upload of that name), otherwise named by content hash
    async uploadImage(imageData, verbose = false, filename = null) {
        const bytes = await ComfyUI.#imageBytes(imageData);
        if (!filename) filename = await ComfyUI.#imageName(bytes);
        if (verbose) {
            console.error("UPLOADING:", filename, bytes.byteLength, "bytes");
        }
        const form = new FormData();
        form.append('image', new Blob([bytes]), filename);
        form.append('type', 'input');
        form.append('subfolder', ComfyUI.UPLOAD_SUBFOLDER);
        form.append('overwrite', 'true');
        const response = await fetch(`http://${this.serverAddress}/upload/image`, { method: 'POST', body: form });
        if (!response.ok) {
            throw new Error(`Image upload failed: ${response.status} ${response.statusText}`);
        }
        const result = await response.json();
        const name = result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
        if (verbose) {
            console.error("UPLOADED:", name);
        }
        return name;
    }

    // Return a copy of the inputs, with any image data values uploaded and replaced by the uploaded filename
    async uploadImageInputs(inputs, verbose = false) {
        if (inputs === null || typeof inputs !== 'object') return inputs;
        const result = { ...inputs };
        for (const key in result) {
            if (ComfyUI.isImageData(result[key])) {
                result[key] = await this.uploadImage(result[key], verbose);
            }
        }
        return result;
    }

    // Return a copy of the prompt data with the inputs set (each at every match of its path), patched for websocketOutput if set
    // Image data inputs must first be uploaded with uploadImageInputs() (or use preparePrompt())
    completePrompt(inputs) {
        // If inputs is a string, assume only the prompt is given
        if (typeof inputs === 'string') {
            inputs = { 'text': inputs };
        }

        // Clone prompt JSON data
        const data = JSON.parse(JSON.stringify(this.promptData));

        // Set specified inputs
        if (inputs !== undefined && inputs !== null) {
            for (const key in inputs) {
                if (ComfyUI.isImageData(inputs[key])) {
                    throw new Error(`Input '${key}' is image data: upload it first with uploadImageInputs() (or use preparePrompt())`);
                }
                const path = this.pathFor(key);
                if (path === null) {
                    throw new Error(`Input '${key}' has its path disabled.`);
                }
                try {
                    ComfyUI.setPath(data, path, inputs[key]);
                } catch (err) {
                    throw new Error(`Input '${key}': ${err.message}`);
                }
            }
        }

        if (this.websocketOutput) {
            ComfyUI.patchWebsocketOutput(data);
        }

        return data;
    }

    // Upload any image data inputs, then return a copy of the prompt data with the inputs set
    async preparePrompt(inputs, verbose = false) {
        return this.completePrompt(await this.uploadImageInputs(inputs, verbose));
    }

    // Save image results to files in the current folder, returning a list of { node_id, index, filename } (Node.js only)
    static async saveImages(imageResults) {
        const fs = await import('node:fs');
        // Process the generated images
        const nowMs = globalThis.performance ? performance.timeOrigin + performance.now() : Date.now();
        const microseconds = Math.floor(nowMs % 1000 * 1000);
        const now = new Date(nowMs);
        const prefix = now.getFullYear().toString().padStart(4, '0') + (now.getMonth() + 1).toString().padStart(2, '0') + now.getDate().toString().padStart(2, '0') + "-" +
                    now.getHours().toString().padStart(2, '0') + now.getMinutes().toString().padStart(2, '0') + now.getSeconds().toString().padStart(2, '0') + "-" +
                    microseconds.toString().padStart(6, '0') + "-" +
                    Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
        const imageFiles = [];
        for (const image of imageResults) {
            // Save image data to file
            const imageFilename = `output_${prefix}_${image.node_id}_${image.index}.png`;
            await fs.promises.writeFile(imageFilename, Buffer.from(image.data));
            imageFiles.push({
                'node_id': image.node_id,
                'index': image.index,
                'filename': imageFilename,
            });
        }
        return imageFiles;
    }

    // Parse a binary WebSocket message: an image as { nodeId (or null), data: ArrayBuffer }, or null if not an image.
    // Event 1 (PREVIEW_IMAGE): 4-byte event type, 4-byte image format, image data.
    // Event 4 (PREVIEW_IMAGE_WITH_METADATA): 4-byte event type, 4-byte metadata length, metadata JSON (with node_id), image data.
    static #parseBinaryImage(buffer) {
        if (buffer.byteLength < 8) return null;
        const view = new DataView(buffer);
        const event = view.getUint32(0);
        if (event === 1) {
            return { nodeId: null, data: buffer.slice(8) };
        }
        if (event === 4) {
            const length = view.getUint32(4);
            let metadata = {};
            try {
                metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
            } catch {
                // Ignore invalid metadata
            }
            return { nodeId: metadata.node_id ?? null, data: buffer.slice(8 + length) };
        }
        return null;
    }

    // Describe a prompt rejected by the server (the /prompt response body)
    static #promptError(body) {
        let result;
        try {
            result = JSON.parse(body);
        } catch {
            return body;
        }
        const error = result.error ?? {};
        let message = typeof error === 'object' ? (error.message ?? 'Unknown error') : String(error);
        if (typeof error === 'object' && error.details) message += ` (${error.details})`;
        for (const [nodeId, nodeError] of Object.entries(result.node_errors ?? {})) {
            for (const item of nodeError.errors ?? []) {
                message += `; node ${nodeId} (${nodeError.class_type}): ${item.message}`;
                if (item.details) message += ` (${item.details})`;
            }
        }
        return message;
    }

    // Queue the prompt data and wait for it to run, returning the output images: a list of { node_id, index, data: ArrayBuffer }
    // Images from SaveImageWebsocket nodes are received over the WebSocket; other output images are fetched from the server.
    async generateImage(data, verbose = false) {
        const serverAddress = this.serverAddress;
        let ws = null;
        try {
            // Generate a unique client ID
            const clientId = crypto.randomUUID();

            // WebSocket URL
            const websocketUrl = `ws://${serverAddress}/ws?clientId=${clientId}`;
            if (verbose) {
                console.error("CONNECTING:", websocketUrl);
            }
            ws = new WebSocket(websocketUrl);
            ws.binaryType = 'arraybuffer';

            // Queue every message as it arrives (so none are missed while awaiting anything else)
            const messages = [];
            let waiting = null;
            let closedError = null;
            ws.onmessage = (event) => {
                if (waiting) {
                    const { resolve } = waiting;
                    waiting = null;
                    resolve(event.data);
                } else {
                    messages.push(event.data);
                }
            };
            const nextMessage = () => {
                if (messages.length > 0) return Promise.resolve(messages.shift());
                if (closedError) return Promise.reject(closedError);
                return new Promise((resolve, reject) => { waiting = { resolve, reject }; });
            };
            await new Promise((resolve, reject) => {
                ws.onopen = () => resolve();
                ws.onerror = () => reject(new Error(`Could not connect to WebSocket: ${websocketUrl}`));
            });
            ws.onerror = null;
            ws.onclose = () => {
                closedError = new Error("WebSocket closed before execution completed");
                if (waiting) {
                    const { reject } = waiting;
                    waiting = null;
                    reject(closedError);
                }
            };

            // Queue prompt
            const promptUrl = `http://${serverAddress}/prompt`;
            const promptData = { "prompt": data, "client_id": clientId };
            if (verbose) {
                console.error("PROMPTING:", promptUrl, promptData);
            }
            const response = await fetch(promptUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(promptData)
            });
            if (!response.ok) {
                throw new Error(`Prompt rejected by server: ${ComfyUI.#promptError(await response.text())}`);
            }
            const queuedPrompt = await response.json();
            const promptId = queuedPrompt['prompt_id'];
            if (verbose) {
                console.error("PROMPT-ID:", promptId);
            }

            // Monitor execution, collecting any images sent over the WebSocket
            const imageResults = [];
            let error = null;
            let currentNode = null;
            while (true) {
                const out = await nextMessage();
                if (typeof out === 'string') {
                    const message = JSON.parse(out);
                    const messageData = message['data'];
                    if (messageData === null || typeof messageData !== 'object' || messageData['prompt_id'] !== promptId) continue;
                    if (message['type'] === 'executing') {
                        currentNode = messageData['node'] ?? null;
                        if (currentNode === null) {
                            break;  // Execution complete
                        }
                    } else if (message['type'] === 'execution_error' || message['type'] === 'execution_interrupted') {
                        error = message;
                    }
                } else {
                    // Binary data: an image (a SaveImageWebsocket output, or a sampler's preview which is ignored)
                    const parsed = ComfyUI.#parseBinaryImage(out);
                    if (parsed === null) continue;
                    const nodeId = parsed.nodeId ?? currentNode;
                    const node = nodeId !== null && Object.hasOwn(data, nodeId) ? data[nodeId] : null;
                    if (node !== null && typeof node === 'object' && node.class_type === ComfyUI.WEBSOCKET_OUTPUT_NODE) {
                        const index = imageResults.filter((image) => image.node_id === nodeId).length;
                        if (verbose) {
                            console.error("WEBSOCKET-IMAGE:", nodeId, index, parsed.data.byteLength, "bytes");
                        }
                        imageResults.push({ 'node_id': nodeId, 'index': index, 'data': parsed.data });
                    }
                }
            }
            if (verbose) {
                console.error("EXECUTION-COMPLETE:", promptId);
            }

            if (error !== null) {
                if (error['type'] === 'execution_interrupted') {
                    throw new Error("Execution interrupted.");
                }
                const details = error['data'];
                throw new Error(`Execution error in node ${details['node_id']} (${details['node_type']}): ${details['exception_type'] ?? ''}: ${details['exception_message'] ?? ''}`.trimEnd());
            }

            // Get history (for images saved on the server by other output nodes)
            if (verbose) {
                console.error("GET HISTORY & IMAGES...");
            }
            const historyResponse = await fetch(`http://${serverAddress}/history/${promptId}`);
            const historyData = await historyResponse.json();
            const history = historyData[promptId] ?? {};

            // Get images
            async function getImage(filename, subfolder, folderType) {
                const url = new URL(`http://${serverAddress}/view`);
                url.searchParams.append('filename', filename);
                url.searchParams.append('subfolder', subfolder);
                url.searchParams.append('type', folderType);
                const response = await fetch(url);
                return await response.arrayBuffer();
            }

            for (const nodeId in history['outputs'] ?? {}) {
                const nodeOutput = history['outputs'][nodeId];
                const images = nodeOutput['images'] ?? [];
                for (let i = 0; i < images.length; i++) {
                    const image = images[i];
                    imageResults.push({
                        'node_id': nodeId,
                        'index': i,
                        'data': await getImage(image['filename'], image['subfolder'], image['type']),
                    });
                }
            }

            if (verbose) {
                console.error("...FINISHED");
            }

            return imageResults;

        } catch (err) {
            console.error("Error generating image:", err);
            throw err;

        } finally {
            if (ws) {
                ws.onclose = null;
                ws.close();
            }
        }

    }

    // Generate images from a prompt file in one call: load, upload any image inputs, set the inputs, generate and save (Node.js only).
    // Returns the saved files: a list of { node_id, index, filename }.
    static async generate(inputs = null, { promptFile = ComfyUI.DEFAULT_PROMPT_FILE, serverAddress = ComfyUI.DEFAULT_SERVER_ADDRESS, paths = null, verbose = false, websocketOutput = false } = {}) {
        const comfy = new ComfyUI(serverAddress, await ComfyUI.loadPrompt(promptFile), paths, websocketOutput);
        const data = await comfy.preparePrompt(inputs, verbose);
        if (verbose) console.error("GENERATING...");
        const imageResults = await comfy.generateImage(data, verbose);
        return await ComfyUI.saveImages(imageResults);
    }

}


// Command-line interface: generate images, printing the output file details (as JSON lines)
async function main() {
    try {
        let verbose = false;
        let promptFile = ComfyUI.DEFAULT_PROMPT_FILE;
        let promptText = null;
        let imageFile = null;
        let denoise = null;
        let websocketOutput = false;

        // Iterate through process.args
        for (let i = 2; i < process.argv.length; i++) {
            const arg = process.argv[i];
            if (arg === '-v' || arg === '--verbose') {
                verbose = true;
            } else if (arg === '-w' || arg === '--websocket') {
                websocketOutput = true;
            } else if (arg === '-f' || arg === '--file') {
                i++;
                if (i < process.argv.length) {
                    promptFile = process.argv[i];
                } else {
                    throw new Error("Missing argument for --file");
                }
            } else if (arg === '-i' || arg === '--image') {
                i++;
                if (i < process.argv.length) {
                    imageFile = process.argv[i];
                } else {
                    throw new Error("Missing argument for --image");
                }
            } else if (arg === '-d' || arg === '--denoise') {
                i++;
                if (i < process.argv.length) {
                    denoise = parseFloat(process.argv[i]);
                    if (isNaN(denoise)) throw new Error(`Invalid value for --denoise: ${process.argv[i]}`);
                } else {
                    throw new Error("Missing argument for --denoise");
                }
            } else if (arg == '--') {
                promptText = process.argv.slice(i + 1).join(' ');
                break;
            } else if (arg.startsWith('-')) {
                throw new Error(`Unknown option: ${arg}`);
            } else {
                // Build the prompt text
                if (promptText === null) {
                    promptText = arg;
                } else {
                    promptText += ' ' + arg;
                }
            }
        }

        if (verbose) console.error("PROMPT:", promptText);
        let inputs = {
            'seed': Math.floor(Math.random() * 2**32),
        };
        if (promptText !== null) {  // otherwise keep the workflow's prompt
            inputs.text = promptText;
        }
        if (denoise !== null) {
            inputs.denoise = denoise;
        }
        if (imageFile !== null) {
            inputs.image = await ComfyUI.fetchFile(imageFile, false);
            if (!inputs.image) throw new Error(`Could not read image file '${imageFile}'`);
        }
        const imageFiles = await ComfyUI.generate(inputs, { promptFile, verbose, websocketOutput });
        if (verbose) console.error("IMAGES:", imageFiles);
        for (const imageFile of imageFiles) {
            console.log(JSON.stringify(imageFile));
        }
    } catch (err) {
        console.error("ERROR: Problem! ", err);
        if (typeof process !== 'undefined') process.exitCode = 1;
        if (err.stack) {
            console.error(err.stack);
        }
    }
}

// Hack to work as a module or standard JS file (top-level await a regexp divided, otherwise an undefined variable divided followed by a comment)
if(0)typeof await/0//0; export default ComfyUI; export { ComfyUI, main }; if (import.meta.main) { await main(); }