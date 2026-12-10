interface Greeting {
  text: string;
}

const greet = (): Greeting => ({ text: "ssr service" });

export default {
  fetch: () => new Response(greet().text),
};
