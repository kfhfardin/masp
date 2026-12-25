import { createHash } from "node:crypto"
import { expect, it } from "vitest"
import { EMBED_MANIFEST, EmbedManifest, checkedWeights, weightSource } from "../src/embed.js"

// LLD 17 §8.5 (D22): the model's files are taken only when each is the file the manifest names.
const bytes = (text: string) => new Uint8Array(Buffer.from(text))
const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const manifest: EmbedManifest = { package: "@scope/runtime", version: "1.2.3", model: "owner/tiny", revision: "a".repeat(40), dims: 4, dtype: "q8", files: [{ path: "config.json", sha256: sha("{}"), size: 2 }, { path: "onnx/model.onnx", sha256: sha("weights"), size: 7 }] }

it("takes every file or none: a changed byte, a wrong size or a file that cannot be fetched is the reason, and nothing is returned", async () => {
  const good: Record<string, string> = { "config.json": "{}", "onnx/model.onnx": "weights" }
  const read = (files: Record<string, string>) => async (path: string) => { if (files[path] === undefined) throw new Error("HTTP 404"); return bytes(files[path]) }
  expect(await checkedWeights(manifest, read(good))).toEqual({ files: [{ path: "config.json", bytes: bytes("{}") }, { path: "onnx/model.onnx", bytes: bytes("weights") }] })
  expect(await checkedWeights(manifest, read({ ...good, "onnx/model.onnx": "weightz" }))).toEqual({ error: "onnx/model.onnx is not the file the manifest names (checksum mismatch)" })
  expect(await checkedWeights(manifest, read({ ...good, "config.json": "{} " }))).toEqual({ error: "config.json is not the file the manifest names (checksum mismatch)" })
  expect(await checkedWeights(manifest, read({ "config.json": "{}" }))).toEqual({ error: "onnx/model.onnx could not be fetched: HTTP 404" })
})

it("names a file at the model's pinned revision, or in a folder, and a manifest that could reach outside its folder is refused", () => {
  expect(weightSource("https://huggingface.co/", manifest, "onnx/model.onnx")).toEqual({ url: `https://huggingface.co/owner/tiny/resolve/${"a".repeat(40)}/onnx/model.onnx` })
  expect("file" in weightSource("/srv/models", manifest, "config.json")).toBe(true)
  expect(EmbedManifest.safeParse(EMBED_MANIFEST).success).toBe(true)
  expect(EMBED_MANIFEST.files.map((f) => f.path)).toEqual(["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"])
  for (const bad of [{ files: [{ path: "../outside", sha256: sha("x"), size: 1 }] }, { files: [{ path: "/etc/passwd", sha256: sha("x"), size: 1 }] }, { model: "../../x" }, { revision: "main" }, { version: "latest" }, { package: "https://evil.example/x.tgz" }, { files: [] }])
    expect(EmbedManifest.safeParse({ ...manifest, ...bad }).success, JSON.stringify(bad)).toBe(false)
})
