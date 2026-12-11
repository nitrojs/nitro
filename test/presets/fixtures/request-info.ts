import { defineHandler } from "nitro";

export default defineHandler((event) => ({ url: event.req.url, ip: event.req.ip }));
