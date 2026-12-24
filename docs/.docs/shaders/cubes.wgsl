// Draws the logo as lit, instanced boxes: 36 vertices each, one instance per cube.
// Lengths are in logo widths, x right, y down, z away from the viewer.

struct Params {
  // Sine and cosine of the yaw, then of the pitch, as in `tilt.ts`.
  turn: vec4f,
  // Where the pointer is on the logo plane, and how strongly it shines.
  light: vec3f,
  bleed: f32,
  cube_size: f32,
  thickness: f32,
  camera: f32,
}
@group(0) @binding(0) var<uniform> params: Params;

struct Cube {
  @builtin(vertex_index) vertex: u32,
  @location(0) home: vec2f,
  @location(1) color: vec3f,
  @location(2) axis: vec3f,
  // Offset from home, and how far the cube has grown to its full size.
  @location(3) offset: vec4f,
}

struct Fragment {
  @builtin(position) position: vec4f,
  @location(0) view: vec3f,
  @location(1) local: vec3f,
  @location(2) @interpolate(flat) extent: vec3f,
  @location(3) @interpolate(flat) color: vec3f,
  @location(4) @interpolate(flat) spin: vec4f,
  @location(5) @interpolate(flat) torn: f32,
}

const NEAR = 0.4;
const FAR = 6.0;
const LIGHT_HEIGHT = 0.16;

fn corner(vertex: u32) -> vec3f {
  var quad = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0),
  );
  let face = vertex / 6u;
  let p = vec3f(quad[vertex % 6u], select(-1.0, 1.0, face >= 3u));
  switch face % 3u {
    case 0u: { return p.zxy; }
    case 1u: { return p.xzy; }
    default: { return p; }
  }
}

fn rotate(p: vec3f, q: vec4f) -> vec3f {
  return p + 2.0 * cross(q.xyz, cross(q.xyz, p) + q.w * p);
}

fn tilt(p: vec3f) -> vec3f {
  let t = params.turn;
  let depth = p.x * t.x + p.z * t.y;
  return vec3f(p.x * t.y - p.z * t.x, p.y * t.w - depth * t.z, p.y * t.z + depth * t.w);
}

@vertex fn vs_main(cube: Cube) -> Fragment {
  let away = length(cube.offset.xyz);
  // In place a cube is a rod as deep as the plate. Torn off, it is a real cube.
  let torn = smoothstep(0.03, 0.25, away);
  let size = params.cube_size * cube.offset.w * (1.0 + min(away * 3.0, 0.3));
  let extent = vec3f(size, size, mix(params.thickness * cube.offset.w, size, torn)) / 2.0;
  let angle = min(away * 5.0, 6.0) / 2.0;
  let spin = vec4f(cube.axis * sin(angle), cos(angle));

  let local = corner(cube.vertex) * extent;
  // Displaced cubes also lift off the plate a little.
  let lift = min(away, 0.12) * 0.5;
  let center = vec3f(cube.home, extent.z - lift) + cube.offset.xyz;
  let view = tilt(center + rotate(local, spin));

  let distance = params.camera + view.z;
  let w = distance / params.camera;
  let depth = (distance - NEAR) * FAR / (FAR - NEAR) / params.camera;

  var out: Fragment;
  out.position = vec4f(vec2f(view.x, -view.y) * 2.0 / params.bleed, depth, w);
  out.view = view;
  out.local = local;
  out.extent = extent;
  out.color = cube.color;
  out.spin = spin;
  out.torn = torn;
  return out;
}

@fragment fn fs_main(in: Fragment) -> @location(0) vec4f {
  // Bends the normal over the edges, as if every cube had a bevel.
  let bevel = in.extent.x * 0.34;
  let past = max(abs(in.local) - (in.extent - bevel), vec3f(0.0));
  let normal = tilt(rotate(normalize(sign(in.local) * past + vec3f(0.0, 0.0, -1e-6)), in.spin));
  let eye = normalize(vec3f(0.0, 0.0, -params.camera) - in.view);

  let sun = normalize(vec3f(-0.5, -0.8, -1.0));
  let sky = 0.5 - 0.5 * normal.y;
  var diffuse = 0.07 + 0.13 * sky + 1.2 * max(dot(normal, sun), 0.0);
  var shine = 0.22 * pow(max(dot(normal, normalize(sun + eye)), 0.0), 48.0);

  let to_light = tilt(vec3f(params.light.xy, -LIGHT_HEIGHT)) - in.view;
  let lamp = normalize(to_light);
  let near = params.light.z * exp(-dot(to_light, to_light) * 9.0);
  diffuse += near * 0.9 * max(dot(normal, lamp), 0.0);
  shine += near * 0.7 * pow(max(dot(normal, normalize(lamp + eye)), 0.0), 24.0);

  // Little light gets down between the cubes, so the walls of the plate fade.
  let deep = (in.local.z + in.extent.z) / (2.0 * in.extent.z);
  let open = mix(1.0 - 0.8 * smoothstep(0.0, 1.0, deep), 1.0, in.torn);

  let linear = (in.color * diffuse + shine) * open;
  return vec4f(pow(min(linear, vec3f(1.0)), vec3f(1.0 / 2.2)), 1.0);
}
