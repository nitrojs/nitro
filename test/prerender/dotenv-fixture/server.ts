export default {
  fetch() {
    return new Response(
      `<!DOCTYPE html><html><body>${process.env.NITRO_TEST_PRERENDER_DOTENV}</body></html>`,
      { headers: { "content-type": "text/html" } }
    );
  },
};
