import { createHash } from 'node:crypto'

const hash = text => createHash('sha256').update(text).digest('hex')

function patch(source, expected, replacements) {
  if (hash(source) !== expected) throw Error('FS_0302_SOURCE_CHANGED')
  for (const [needle, replacement] of replacements) {
    if (source.split(needle).length !== 2) throw Error(`FS_0302_ANCHOR_CHANGED: ${needle}`)
    source = source.replace(needle, () => replacement)
  }
  return source
}

export function patchFileOperations0302(source) {
  return patch(source, 'faa698d1e659bbd2cd48b2a1a823d832dedd35000ba4f61dbdc9b87b401ea1aa', [
    ['const raw = decode(await readFile(path, display, "edit"), "edit", display);',
      'const bytes = await readFile(path, display, "edit");\n\t\tconst raw = decode(bytes, "edit", display);'],
    ['crlf: crlfOf(raw)', 'crlf: crlfOf(raw),\n\t\t\tutf8Bom: bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf'],
    ['const { content: before, crlf } = await readForEdit', 'const { content: before, crlf, utf8Bom } = await readForEdit'],
    ['restore(after, crlf), Number(existing.mode', '(utf8Bom ? "\\uFEFF" : "") + restore(after, crlf), Number(existing.mode'],
    ['const { path, display, verb, content, crlf, version }', 'const { path, display, verb, content, crlf, utf8Bom, version }'],
    ['restore(content, crlf), Number(existing.mode', '(utf8Bom ? "\\uFEFF" : "") + restore(content, crlf), Number(existing.mode'],
    ['destinationDisplay, content, crlf, expected, basisMaxBytes }', 'destinationDisplay, content, crlf, utf8Bom, expected, basisMaxBytes }'],
    ['const stored = restore(content, crlf);', 'const stored = (utf8Bom ? "\\uFEFF" : "") + restore(content, crlf);'],
    ['crlf: loaded.crlf,\n\t\t\t\t\tversion:', 'crlf: loaded.crlf,\n\t\t\t\t\tutf8Bom: loaded.utf8Bom,\n\t\t\t\t\tversion:'],
    ['crlf: loaded.crlf,\n\t\t\t\texpected:', 'crlf: loaded.crlf,\n\t\t\t\tutf8Bom: loaded.utf8Bom,\n\t\t\t\texpected:'],
  ])
}

export function patchLocalFs0302(source) {
  return patch(source, 'd2d6173d9eb1ede8e6d88361291e80e031e2897ceb659a3ab59ca36bcf74ffc8', [
    ['from "@deepseek-ai/dsh-util-file-operations"', 'from "./file-operations.js"'],
  ])
}

export function patchSandboxFs0302(source) {
  return patch(source, 'e0a22cbb4cbd04c10f2b2ca6b223c9956afcd32fdfe0d0b83959a34de8c6841a', [
    ['from "@deepseek-ai/dsh-fs-local"', 'from "./local.js"'],
  ])
}
