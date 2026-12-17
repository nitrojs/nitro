// Build-time replacements (`import.meta.*`) must not rewrite imported JSON contents
import replacements from "../files/replacements.json" with { type: "json" };

export default () => replacements;
