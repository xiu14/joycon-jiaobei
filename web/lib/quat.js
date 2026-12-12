// Minimal quaternion helpers. Quaternions are [w, x, y, z]; vectors are [x, y, z].

export const qIdentity = () => [1, 0, 0, 0];

export function qMul(a, b) {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

export function qConj(q) {
  return [q[0], -q[1], -q[2], -q[3]];
}

export function qNormalize(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export function qRotate(q, v) {
  const p = qMul(qMul(q, [0, v[0], v[1], v[2]]), qConj(q));
  return [p[1], p[2], p[3]];
}

// Rotation by the rotation vector r (axis * angle in radians).
export function qFromRotationVector(r) {
  const angle = Math.hypot(r[0], r[1], r[2]);
  if (angle < 1e-9) return qNormalize([1, r[0] / 2, r[1] / 2, r[2] / 2]);
  const s = Math.sin(angle / 2) / angle;
  return [Math.cos(angle / 2), r[0] * s, r[1] * s, r[2] * s];
}

// Shortest rotation taking unit vector u onto unit vector v.
export function qFromUnitVectors(u, v) {
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  if (d < -0.999999) {
    // Opposite: rotate 180° about any axis perpendicular to u.
    const axis = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
    const n = normalize(axis);
    return [0, n[0], n[1], n[2]];
  }
  const c = cross(u, v);
  return qNormalize([1 + d, c[0], c[1], c[2]]);
}

export function qSlerp(a, b, t) {
  let [bw, bx, by, bz] = b;
  let d = a[0] * bw + a[1] * bx + a[2] * by + a[3] * bz;
  if (d < 0) {
    d = -d;
    bw = -bw; bx = -bx; by = -by; bz = -bz;
  }
  if (d > 0.9995) {
    return qNormalize([a[0] + (bw - a[0]) * t, a[1] + (bx - a[1]) * t, a[2] + (by - a[2]) * t, a[3] + (bz - a[3]) * t]);
  }
  const theta = Math.acos(d);
  const s = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / s;
  const wb = Math.sin(t * theta) / s;
  return [a[0] * wa + bw * wb, a[1] * wa + bx * wb, a[2] * wa + by * wb, a[3] * wa + bz * wb];
}

export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(v) {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

export function angleBetween(a, b) {
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
  return Math.acos(Math.max(-1, Math.min(1, d)));
}
