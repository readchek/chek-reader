// Puts the frame's page and the Swift package's reader.js next to the
// compiled frame.js, so Web/dist/frame holds every file an app serves.
//
// frame.js is a classic script and can't import, so the compiled css.js
// goes in front of it, as `chekCss`.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs"

const root = new URL("../../", import.meta.url)
const out = new URL("Web/dist/frame/", root)
copyFileSync(new URL("Web/frame/frame.html", root), new URL("frame.html", out))
copyFileSync(new URL("Sources/ChekReaderNavigator/Resources/reader.js", root), new URL("reader.js", out))

const css = readFileSync(new URL("Web/dist/css.js", root), "utf8")
const exported = [...css.matchAll(/^export function (\w+)/gm)].map((match) => match[1])
if (exported.length === 0 || /^(import|export (?!function ))/m.test(css)) {
    throw new Error("css.js must export functions and import nothing, so it can be put in frame.js.")
}
const frame = readFileSync(new URL("frame.js", out), "utf8")
writeFileSync(
    new URL("frame.js", out),
    `const chekCss = (() => {\n${css.replace(/^export function /gm, "function ")}return { ${exported.join(", ")} };\n})();\n${frame}`,
)
