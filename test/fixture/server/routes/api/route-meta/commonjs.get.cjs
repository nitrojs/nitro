const { defineRouteMeta } = require("nitro");
const { defineHandler, getRouteMeta } = require("nitro/h3");

defineRouteMeta({
  source: "cjs",
  custom: {
    nested: { answer: 42 },
  },
});

module.exports = defineHandler((event) => ({ meta: getRouteMeta(event) }));
