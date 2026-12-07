import { defineHandler } from "nitro";
import { getProperty } from "dot-prop";

// `dot-prop` is an ESM package with a `.js` entry, externalized by Nitro (#5109)
export default defineHandler(() => ({ value: getProperty({ a: { b: "external" } }, "a.b") }));
