const { defineRouteMeta } = require("nitro");
const { defineHandler, getRouteMeta } = require("nitro/h3");

defineRouteMeta({
  source: "cts",
  custom: {
    nested: { answer: 43 },
    list: ["read", { enabled: true }],
    nullable: null,
  },
});

module.exports = defineHandler(function () {
  return { meta: getRouteMeta(arguments[0]) };
});
