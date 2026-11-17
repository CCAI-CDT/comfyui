// ComfyUI Image Generation
// Dan Jackson, 2026.

class ComfyUI {

    static DEFAULT_SERVER_ADDRESS = "localhost:8188";  // "localhost:8000" "localhost:8188" 
    static DEFAULT_PROMPT_FILE = "default.json";
    static UPLOAD_SUBFOLDER = "comfy_image";  // Subfolder of the ComfyUI 'input' folder that input images are uploaded to

    constructor(serverAddress, promptData, paths = null) {
        this.serverAddress = serverAddress || ComfyUI.DEFAULT_SERVER_ADDRESS;
        this.promptData = promptData;
        this.paths = paths;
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

    static async fetchPromptFile(promptFilename, promptPathsFile = true) {
        // Automatically determine paths filename (optional: it may not exist if inputs specify their own JSONPath)
        const pathsOptional = (promptPathsFile === true);
        if (pathsOptional) {
            promptPathsFile = promptFilename.replace(/\.[^/.]+$/, "") + ".paths.json";
        }

        const rawPromptData = await ComfyUI.fetchFile(promptFilename);
        let rawPaths = await ComfyUI.fetchFile(promptPathsFile, true, pathsOptional);

        return {
            ...ComfyUI.parsePromptContents(rawPromptData, rawPaths),
            promptContents: rawPromptData,
            pathsContents: rawPaths,
        }
    }

    // Parse prompt (and optional paths) file contents: JSON text, or already-parsed objects.
    // Empty or missing contents result in null.
    static parsePromptContents(promptContents, pathsContents = null) {
        const parse = (contents, what) => {
            if (contents === null || contents === undefined) return null;
            if (typeof contents !== 'string') return contents;
            if (contents.trim() === '') return null;
            try {
                return JSON.parse(contents);
            } catch (err) {
                throw new SyntaxError(`Invalid ${what} JSON: ${err.message}`);
            }
        };
        return {
            promptData: parse(promptContents, 'prompt'),
            paths: parse(pathsContents, 'paths'),
        };
    }

    // Support single-element access subset of JSONPath
    static parseJsonPath(path) {
        if (typeof path !== 'string') {
            throw new TypeError(`JSONPath must be a string, not ${typeof path}`);
        }
        const original = path;
        const error = (message, pos) => new SyntaxError(`Invalid JSONPath '${original}' at position ${pos}: ${message}`);
        const isNameChar = (c) => /[A-Za-z0-9_]/.test(c) || c.charCodeAt(0) >= 0x80;
        const isDigit = (c) => c >= '0' && c <= '9';
        const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
        const escapes = { '"': '"', "'": "'", '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t' };
        // Normalize the optional root
        let offset = 0;
        if (!path.startsWith('$')) {
            if (path.startsWith('[') || path.startsWith('.')) {
                path = '$' + path;
                offset = -1;
            } else {
                path = '$.' + path;
                offset = -2;
            }
        }
        const segments = [];
        const n = path.length;
        let i = 1;
        while (i < n) {
            let c = path[i];
            if (c === '.') {
                i++;
                if (path[i] === '.') throw error("recursive descent '..' is not supported", i - 1 + offset);
                if (path[i] === '*') throw error("wildcard '*' is not supported", i + offset);
                const start = i;
                while (i < n && isNameChar(path[i])) i++;
                if (i === start) throw error("expected a member name after '.'", i + offset);
                segments.push(path.slice(start, i));
            } else if (c === '[') {
                i++;
                while (i < n && isSpace(path[i])) i++;
                if (i >= n) throw error("unterminated '['", i + offset);
                c = path[i];
                if (c === '*') throw error("wildcard '*' is not supported", i + offset);
                if (c === '?') throw error("filter expressions '[?(...)]' are not supported", i + offset);
                if (c === '(') throw error("script expressions '[(...)]' are not supported", i + offset);
                if (c === ':') throw error("slices '[start:end]' are not supported", i + offset);
                if (c === "'" || c === '"') {
                    const quote = c;
                    i++;
                    let name = '';
                    while (true) {
                        if (i >= n) throw error("unterminated string", i + offset);
                        c = path[i];
                        if (c === quote) {
                            i++;
                            break;
                        }
                        if (c === '\\') {
                            i++;
                            if (i >= n) throw error("unterminated escape sequence", i + offset);
                            const e = path[i];
                            if (Object.hasOwn(escapes, e)) {
                                name += escapes[e];
                                i++;
                            } else if (e === 'u') {
                                const hex = path.slice(i + 1, i + 5);
                                if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw error("invalid \\u escape sequence", i + offset);
                                name += String.fromCharCode(parseInt(hex, 16));
                                i += 5;
                            } else {
                                throw error(`invalid escape sequence '\\${e}'`, i + offset);
                            }
                        } else {
                            name += c;
                            i++;
                        }
                    }
                    segments.push(name);
                } else if (c === '-' || isDigit(c)) {
                    const start = i;
                    if (c === '-') i++;
                    while (i < n && isDigit(path[i])) i++;
                    const digits = path.slice(start, i);
                    if (digits === '' || digits === '-') throw error("expected an array index", i + offset);
                    segments.push(parseInt(digits, 10));
                } else {
                    throw error(`unexpected character '${c}' in '[...]'`, i + offset);
                }
                while (i < n && isSpace(path[i])) i++;
                if (i >= n) throw error("unterminated '['", i + offset);
                c = path[i];
                if (c === ':') throw error("slices '[start:end]' are not supported", i + offset);
                if (c === ',') throw error("multiple elements '[a,b,...]' are not supported", i + offset);
                if (c !== ']') throw error(`expected ']' but found '${c}'`, i + offset);
                i++;
            } else {
                throw error(`unexpected character '${c}'`, i + offset);
            }
        }
        return segments;
    }

    // Validate a single step, returning the normalized key/index for the container
    static #jsonPathStep(d, segment, path, create = false) {
        if (typeof segment === 'number') {
            if (!Array.isArray(d)) {
                throw new TypeError(`JSONPath '${path}': index [${segment}] used on a non-array (${d === null ? 'null' : typeof d})`);
            }
            if (segment < -d.length || segment >= d.length) {
                throw new RangeError(`JSONPath '${path}': index [${segment}] out of range (length ${d.length})`);
            }
            return segment < 0 ? d.length + segment : segment;
        }
        if (d === null || typeof d !== 'object' || Array.isArray(d)) {
            throw new TypeError(`JSONPath '${path}': member '${segment}' used on a non-object (${d === null ? 'null' : Array.isArray(d) ? 'array' : typeof d})`);
        }
        if (!create && !Object.hasOwn(d, segment)) {
            throw new Error(`JSONPath '${path}': member '${segment}' not found`);
        }
        return segment;
    }

    // Return the value at the JSONPath in data
    static getJsonPath(data, path) {
        let d = data;
        for (const segment of ComfyUI.parseJsonPath(path)) {
            d = d[ComfyUI.#jsonPathStep(d, segment, path)];
        }
        return d;
    }

    // Set the value at the JSONPath in data (a final object member is created if it does not exist)
    static setJsonPath(data, path, value) {
        const segments = ComfyUI.parseJsonPath(path);
        if (segments.length === 0) {
            throw new Error(`JSONPath '${path}': cannot set the root element`);
        }
        let d = data;
        for (const segment of segments.slice(0, -1)) {
            d = d[ComfyUI.#jsonPathStep(d, segment, path)];
        }
        d[ComfyUI.#jsonPathStep(d, segments[segments.length - 1], path, true)] = value;
    }

    // Whether an input value is image data to be uploaded (rather than, e.g., a string filename already on the server)
    static isImageData(value) {
        return value instanceof ArrayBuffer || ArrayBuffer.isView(value) || (typeof Blob !== 'undefined' && value instanceof Blob);
    }

    // Determine an image file extension from its data (defaults to '.png')
    static #imageExtension(bytes) {
        const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
        if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return '.png';
        if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return '.jpg';
        if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return '.gif';
        if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return '.webp';
        return '.png';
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
        return name + ComfyUI.#imageExtension(bytes);
    }

    // Upload image data (ArrayBuffer, typed array, Blob or File) to the ComfyUI 'input' folder, returning the name to use for a LoadImage node
    async uploadImage(imageData, verbose = false) {
        let bytes;
        if (typeof Blob !== 'undefined' && imageData instanceof Blob) {
            bytes = new Uint8Array(await imageData.arrayBuffer());
        } else if (ArrayBuffer.isView(imageData)) {
            bytes = new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength);
        } else {
            bytes = new Uint8Array(imageData);
        }
        const filename = await ComfyUI.#imageName(bytes);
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

    // Image data inputs must first be uploaded with uploadImageInputs()
    completePrompt(inputs, queryValues) {
        // If inputs is a string, assume only the prompt is given
        if (typeof inputs === 'string') {
            inputs = { 'text': inputs };
        }
        
        // Clone prompt JSON data
        const data = JSON.parse(JSON.stringify(this.promptData));

        // Set specified inputs
        if (inputs !== undefined && inputs !== null) {
            for (const key in inputs) {
                if (!queryValues && ComfyUI.isImageData(inputs[key])) {
                    throw new Error(`Input '${key}' is image data: upload it first with uploadImageInputs()`);
                }
                // Keys beginning with '$' are used as a JSONPath directly, otherwise look up in the paths
                let path = null;
                if (key.startsWith('$')) {
                    path = key;
                } else if (this.paths !== undefined && this.paths !== null && Object.hasOwn(this.paths, key)) {
                    path = this.paths[key];
                }
                if (path === null) {
                    // Locate the first matching key, depth-first search
                    function findKey(obj, filter) {
                        if (obj != null && typeof obj === 'object') {
                            for (const [key, value] of Object.entries(obj)) {
                                if (!filter(obj, key, value)) {
                                    return false;
                                }
                                if (!findKey(value, filter)) {
                                    return false;
                                }
                            }
                        }
                        return true;
                    };
                    let found = false;
                    findKey(data, (o, k, v) => {
                        if (!found && k === key) {
                            if (queryValues) {
                                inputs[key ] = o[k];
                            } else {
                                o[k] = inputs[key];
                            }
                            found = true;
                        }
                        return !found;
                    });
                    if (!found) {
                        throw new Error(`Path for input '${key}' was not specified, and a search did not find a matching key in the prompt data.`);
                    }
                } else {
                    if (queryValues) {
                        inputs[key] = ComfyUI.getJsonPath(data, path);
                    } else {
                        ComfyUI.setJsonPath(data, path, inputs[key]);
                    }
                }
            }
        }

        return data;
    }

    async saveImages(imageResults) {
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
            await new Promise((resolve, reject) => {
                ws.onopen = () => resolve();
                ws.onerror = (err) => reject(err);
            });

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
            const queuedPrompt = await response.json();
            const promptId = queuedPrompt['prompt_id'];
            if (verbose) {
                console.error("PROMPT-ID:", promptId);
            }
            
            // Monitor Execution Status
            while (true) {
                const out = await new Promise((resolve) => {
                    ws.onmessage = (event) => resolve(event.data);
                });
                if (typeof out === 'string') {
                    const message = JSON.parse(out);
                    if (message['type'] === 'executing') {
                        const data = message['data'];
                        if (data['node'] === null && data['prompt_id'] === promptId) {
                            break;  // Execution complete
                        }
                    }
                } else {
                    // Binary data (preview images)
                    continue;
                }
            }
            if (verbose) {
                console.error("EXECUTION-COMPLETE:", promptId);
            }

            if (verbose) {
                console.error("GET HISTORY & IMAGES...");
            }

            // Get history
            const historyResponse = await fetch(`http://${serverAddress}/history/${promptId}`);
            const historyData = await historyResponse.json();
            const history = historyData[promptId];

            // Get images
            async function getImage(filename, subfolder, folderType) {
                const url = new URL(`http://${serverAddress}/view`);
                url.searchParams.append('filename', filename);
                url.searchParams.append('subfolder', subfolder);
                url.searchParams.append('type', folderType);
                const response = await fetch(url);
                return await response.arrayBuffer();
            }

            const outputImages = {};
            for (const nodeId in history['outputs']) {
                const nodeOutput = history['outputs'][nodeId];
                const imagesOutput = [];
                if ('images' in nodeOutput) {
                    for (const image of nodeOutput['images']) {
                        const imageData = await getImage(image['filename'], image['subfolder'], image['type']);
                        imagesOutput.push(imageData);
                    }
                }
                outputImages[nodeId] = imagesOutput;
            }

            const imageResults = [];
            for (const nodeId in outputImages) {
                for (let i = 0; i < outputImages[nodeId].length; i++) {
                    imageResults.push({
                        'node_id': nodeId,
                        'index': i,
                        'data': outputImages[nodeId][i],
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
                ws.close();
            }
        }

    }

}


async function main() {
    try {
        let verbose = false;
        let promptFile = ComfyUI.DEFAULT_PROMPT_FILE;
        let promptText = null;
        let imageFile = null;
        let denoise = null;

        // Iterate through process.args
        for (let i = 2; i < process.argv.length; i++) {
            const arg = process.argv[i];
            if (arg === '-v' || arg === '--verbose') {
                verbose = true;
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
            'text': promptText,
            'seed': Math.floor(Math.random() * 2**32),
        };
        if (denoise !== null) {
            inputs.denoise = denoise;
        }
        if (imageFile !== null) {
            inputs.image = await ComfyUI.fetchFile(imageFile, false);
            if (!inputs.image) throw new Error(`Could not read image file '${imageFile}'`);
        }
        const { promptData, paths } = await ComfyUI.fetchPromptFile(promptFile, true);
        const serverAddress = ComfyUI.DEFAULT_SERVER_ADDRESS;
        const comfy = new ComfyUI(serverAddress, promptData, paths);
        inputs = await comfy.uploadImageInputs(inputs, verbose);
        const data = comfy.completePrompt(inputs);
        if (verbose) console.error("GENERATING...", data);
        const imageResults = await comfy.generateImage(data, verbose);
        if (verbose) console.error("SAVING...", imageResults);
        const imageFiles = await comfy.saveImages(imageResults);
        if (verbose) console.error("IMAGES:", imageFiles);
        for (const imageFile of imageFiles) {
            console.log(JSON.stringify(imageFile));
        }
    } catch (err) {
        console.error("ERROR: Problem! ", err);
        if (err.stack) {
            console.error(err.stack);
        }
    }
}

// Hack to work as a module or standard JS file (top-level await a regexp divided, otherwise an undefined variable divided followed by a comment)
if(0)typeof await/0//0; export default ComfyUI; if (import.meta.main) { await main(); }