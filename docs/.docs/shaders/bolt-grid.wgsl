// Pass 2: draws every texel of the scene as a square whose size and opacity
// follow its brightness. Premultiplied output, so the page shows through.

struct Params { ink: vec4f, accent: vec4f, cells: f32, edge: f32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var scene: texture_2d<f32>;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let grid = uv * params.cells;
  let texel = textureLoad(scene, vec2i(clamp(grid, vec2f(0.0), vec2f(params.cells - 1.0))), 0);
  let half_size = mix(0.12, 0.42, smoothstep(0.0, 0.75, texel.r));
  let d = abs(fract(grid) - 0.5);
  let mask = 1.0 - smoothstep(half_size - params.edge, half_size + params.edge, max(d.x, d.y));
  let alpha = mask * texel.r;
  return vec4f(mix(params.ink.rgb, params.accent.rgb, texel.g) * alpha, alpha);
}
