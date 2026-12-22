// Pass 1: raymarches the extruded Nitro bolt into a tiny target, one texel per
// grid cell. Output: r = brightness, g = 1 on the bolt and 0 around it.

// `angle` is yaw and pitch. `pointer` is in scene units (y up), and `hover`
// fades the light around it in and out.
struct Params { angle: vec2f, pointer: vec2f, cells: f32, hover: f32 }
@group(0) @binding(0) var<uniform> params: Params;

const STEPS = 48;
const DEPTH = 0.2;
const ROUND = 0.035;

fn bolt2d(p: vec2f) -> f32 {
  var v = array<vec2f, 8>(
    vec2f(-0.30, 1.0), vec2f(0.24, 1.0), vec2f(0.08, 0.2), vec2f(0.64, 0.2),
    vec2f(-0.18, -1.0), vec2f(-0.34, -1.0), vec2f(-0.08, -0.16), vec2f(-0.62, -0.16),
  );
  var d = dot(p - v[0], p - v[0]);
  var s = 1.0;
  var j = 7;
  for (var i = 0; i < 8; i++) {
    let e = v[j] - v[i];
    let w = p - v[i];
    let b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
    d = min(d, dot(b, b));
    let c1 = p.y >= v[i].y;
    let c2 = p.y < v[j].y;
    let c3 = e.x * w.y > e.y * w.x;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) { s = -s; }
    j = i;
  }
  return s * sqrt(d);
}

fn rotate(p: vec3f, angle: vec2f) -> vec3f {
  let c = cos(angle);
  let s = sin(angle);
  let q = vec3f(p.x, c.y * p.y - s.y * p.z, s.y * p.y + c.y * p.z);
  return vec3f(c.x * q.x + s.x * q.z, q.y, c.x * q.z - s.x * q.x);
}

fn scene(p: vec3f, angle: vec2f) -> f32 {
  let q = rotate(p, angle);
  let w = vec2f(bolt2d(q.xy) + ROUND, abs(q.z) - DEPTH + ROUND);
  return min(max(w.x, w.y), 0.0) + length(max(w, vec2f(0.0))) - ROUND;
}

fn normal(p: vec3f, angle: vec2f) -> vec3f {
  let e = vec2f(0.004, -0.004);
  return normalize(
    e.xyy * scene(p + e.xyy, angle) + e.yyx * scene(p + e.yyx, angle) +
    e.yxy * scene(p + e.yxy, angle) + e.xxx * scene(p + e.xxx, angle)
  );
}

fn bell(x: f32) -> f32 {
  return exp(-x * x);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let p = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) * 1.55;
  let angle = params.angle;
  let glow = params.hover * bell(length(p - params.pointer) * 3.0);

  let ro = vec3f(p * 0.86, 4.0);
  let rd = normalize(vec3f(p * 0.14, -4.0));
  var t = 3.0;
  var hit = false;
  for (var i = 0; i < STEPS; i++) {
    let d = scene(ro + rd * t, angle);
    if (d < 0.002) { hit = true; break; }
    t += d;
    if (t > 6.0) { break; }
  }

  if (hit) {
    let pos = ro + rd * t;
    let n = normal(pos, angle);
    let key = max(dot(n, normalize(vec3f(-0.5, 0.6, 0.75))), 0.0);
    let side = 1.0 - abs(n.z);
    let shade = 0.16 + 0.62 * key + 0.16 * pos.y + 0.12 * side + 0.35 * glow;
    return vec4f(clamp(shade, 0.12, 1.0), 1.0, 0.0, 1.0);
  }

  // Around the bolt the grid is dark until the pointer lights it up.
  let fade = smoothstep(1.55, 0.9, length(p));
  return vec4f(fade * 0.45 * glow, 0.0, 0.0, 1.0);
}
