// "Rich" graphics: a second look for the same scene, switched with one uniform.
//   water     real wave shapes, sky reflection at shallow angles, sun glint, foam at the banks
//   ground    surface grain, a wet band at the waterline, darker canyon floor, drifting cloud shadows
//   metal     a soft sky sheen and a sun highlight on the truck and the bridge
//   trees     sway in the wind
// Everything is computed inside the shaders that already draw the scene (no extra passes, no
// extra render targets), so it costs a few texture lookups per pixel. Classic mode sets uRich to
// 0 and the shaders return exactly what they returned before.
import * as THREE from '../vendor/three.module.min.js';
import { PAL, WATER_Y } from './config.js';

export const RICH = {
  on: false,
  u: {
    uRich: { value: 0 },
    uLite: { value: 0 },                                // 1 = cheaper Rich (set by quality.js on a slow headset)
    uTime: { value: 0 },
    uNoise: { value: null },
    uSunDir: { value: new THREE.Vector3(0.72, 0.5, 0.48).normalize() },
    uSkyTop: { value: new THREE.Color(PAL.skyTop) },
    uSkyMid: { value: new THREE.Color(PAL.skyMid) },
    uSkyHor: { value: new THREE.Color(PAL.fog) },
    uSunCol: { value: new THREE.Color(PAL.sun) },
    uWaterY: { value: WATER_Y },
    uGap: { value: 28 },
    uPier: { value: new THREE.Vector3(0, 0, 0) },      // x, z, 1 if the level has a pier
  },
};

// ---------- one small tiling noise texture, generated at load ----------
// R, G: slope of a wavy field (water ripple normals)   B: fine grain   A: big soft blobs (clouds)
function tileNoise(size, cells, seed) {
  // periodic value noise with `cells` lattice cells across the texture
  const lat = new Float32Array(cells * cells);
  let s = seed * 9301 + 49297;
  for (let i = 0; i < lat.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; lat[i] = s / 4294967296; }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = x / size * cells, fy = y / size * cells;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
    const g = (i, j) => lat[((j % cells + cells) % cells) * cells + ((i % cells + cells) % cells)];
    out[y * size + x] = (g(x0, y0) * (1 - ux) + g(x0 + 1, y0) * ux) * (1 - uy) + (g(x0, y0 + 1) * (1 - ux) + g(x0 + 1, y0 + 1) * ux) * uy;
  }
  return out;
}
function fbm(size, cells, octaves, seed) {
  const out = new Float32Array(size * size);
  let amp = 0.5, tot = 0;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(size, cells << o, seed + o * 17);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    tot += amp; amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}
export function noiseTexture() {
  const N = 128, data = new Uint8Array(N * N * 4);
  const wav = fbm(N, 4, 4, 3), grain = fbm(N, 8, 4, 11), blob = fbm(N, 2, 3, 29);
  const at = (a, x, y) => a[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    const dx = (at(wav, x + 1, y) - at(wav, x - 1, y)) * 9, dy = (at(wav, x, y + 1) - at(wav, x, y - 1)) * 9;
    data[i] = Math.max(0, Math.min(255, 127.5 + dx * 127.5));
    data[i + 1] = Math.max(0, Math.min(255, 127.5 + dy * 127.5));
    data[i + 2] = Math.round(grain[y * N + x] * 255);
    data[i + 3] = Math.round(blob[y * N + x] * 255);
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}
RICH.u.uNoise.value = noiseTexture();

// ---------- hooks for the standard Lambert materials ----------
const PARS_V = 'varying vec3 vRichW;\nuniform float uRich, uTime;\n';
const WORLD_V = `
  {
    vec4 richP = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      richP = instanceMatrix * richP;
    #endif
    vRichW = (modelMatrix * richP).xyz;
  }`;
const PARS_F = 'varying vec3 vRichW;\nuniform float uRich, uLite, uTime, uWaterY;\nuniform sampler2D uNoise;\nuniform vec3 uSunDir, uSkyHor, uSunCol;\n';

// kind: 'ground' (static scenery), 'metal' (truck, bridge), 'tree' (instanced foliage), 'far' (mountains)
export function enrich(material, kind) {
  material.customProgramCacheKey = () => 'rich-' + kind;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, RICH.u);
    shader.vertexShader = PARS_V + shader.vertexShader;
    if (kind === 'tree') {
      // the tree bends from its base; taller parts move more, each tree has its own phase
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float richPh = instanceMatrix[3][0] * 0.37 + instanceMatrix[3][2] * 0.23;
          float richH = max(transformed.y - 1.0, 0.0);
          float richS = (sin(uTime * 1.15 + richPh) + 0.45 * sin(uTime * 2.6 + richPh * 1.7)) * 0.012 * richH * richH * uRich;
          transformed.x += richS; transformed.z += richS * 0.6;
        #endif`);
    }
    if (kind === 'grass') {
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float richPh = instanceMatrix[3][0] * 1.3 + instanceMatrix[3][2] * 0.9;
          float richS = (sin(uTime * 2.1 + richPh) + 0.5 * sin(uTime * 4.3 + richPh * 1.9)) * 0.22 * transformed.y * transformed.y * uRich;
          transformed.x += richS; transformed.z += richS * 0.5;
        #endif`);
    }
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', WORLD_V + '\n#include <project_vertex>');
    shader.fragmentShader = PARS_F + shader.fragmentShader;
    if (kind === 'grass') {
      shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          float rc = texture2D(uNoise, (vRichW.xz + vec2(uTime * 2.2, uTime * 0.9)) * 0.0031).a;
          reflectedLight.directDiffuse *= 0.62 + 0.38 * smoothstep(0.38, 0.6, rc);
        }`);
    }
    if (kind === 'ground' || kind === 'tree') {
      // (after the normal is known and before the lights use the colour; skipped entirely in Classic)
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (uRich > 0.5) {
          // grain at two sizes, following the surface in all three directions
          vec2 ruv = vRichW.xz + vRichW.y * vec2(0.61, 0.37);
          float rg = texture2D(uNoise, ruv * 0.021).b;
          if (uLite < 0.5) rg = rg * 0.6 + texture2D(uNoise, ruv * 0.19).b * 0.4;
          rg = smoothstep(0.28, 0.72, rg);
          diffuseColor.rgb *= 0.82 + 0.34 * rg;
          ${kind === 'ground' ? `
          // steep faces show rock layers
          if (uLite < 0.5) {
            float rsteep = smoothstep(0.35, 0.8, 1.0 - abs(dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz))));
            float rlay = texture2D(uNoise, vec2(vRichW.y * 0.085 + rg * 0.05, 0.37 + (vRichW.x + vRichW.z) * 0.006)).b;
            diffuseColor.rgb *= mix(1.0, 0.8 + 0.4 * smoothstep(0.3, 0.7, rlay), rsteep);
          }
          // wet rock just above the water
          diffuseColor.rgb *= mix(1.0, 0.62, smoothstep(uWaterY + 1.5, uWaterY + 0.15, vRichW.y + (rg - 0.5) * 0.9));` : ''}
        }`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (uRich > 0.5) {
          // cloud shadows drift over the land; the canyon gets less sky light toward the bottom
          float rc = texture2D(uNoise, (vRichW.xz + vec2(uTime * 2.2, uTime * 0.9)) * 0.0031).a;
          reflectedLight.directDiffuse *= 0.62 + 0.38 * smoothstep(0.38, 0.6, rc);
          reflectedLight.indirectDiffuse *= 0.5 + 0.5 * smoothstep(uWaterY - 2.0, -1.0, vRichW.y);
        }`);
    }
    if (kind === 'metal') {
      shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_fragment>', `#include <envmap_fragment>
        if (uRich > 0.5) {
          // painted metal: sky sheen at grazing angles and a sun highlight
          vec3 rv = normalize(vViewPosition);
          float rrim = pow(1.0 - clamp(dot(normal, rv), 0.0, 1.0), 4.0);
          vec3 rsun = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
          float rsp = pow(max(dot(normal, normalize(rv + rsun)), 0.0), 56.0);
          outgoingLight += uSkyHor * rrim * 0.2 + uSunCol * rsp * 0.3;
        }`);
    }
    if (kind === 'far') {
      // distant mountains fade into the haze toward their feet
      shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_fragment>', `#include <envmap_fragment>
        if (uRich > 0.5) outgoingLight = mix(outgoingLight, uSkyHor, 0.55 * smoothstep(70.0, -12.0, vRichW.y));`);
    }
  };
  material.needsUpdate = true;
  return material;
}

// ---------- water ----------
// Four trochoidal (Gerstner) waves move the surface; the pixel shader adds small ripples from the
// noise texture, reflects the sky more at shallow angles (Fresnel), darkens the reflection near the
// cliffs, and puts foam where the water meets the banks, the pier and wave crests.
const SKY_GLSL = `
  vec3 skyColor(vec3 d, vec3 top, vec3 mid, vec3 hor) {
    float h = max(d.y, 0.0);
    vec3 c = mix(hor, mid, smoothstep(0.0, 0.22, h));
    return mix(c, top, smoothstep(0.16, 0.85, h));
  }`;
function fogOutColor() {
  const c = new THREE.Color(PAL.fog).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return new THREE.Vector3(c.r, c.g, c.b);
}
export function richWaterMaterial(fog) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...RICH.u,
      deep: { value: new THREE.Color(0x1f6f73) }, shallow: { value: new THREE.Color(0x58b6a6) },
      rock: { value: new THREE.Color(PAL.rockC) },
      fogOut: { value: fogOutColor() }, fogNear: fog.near, fogFar: fog.far,
    },
    vertexShader: `
      uniform float uTime;
      attribute float aBank;
      varying vec3 vW; varying vec3 vN; varying float vCrest; varying float vBank; varying float vDepth;
      // direction (xz), wavelength, steepness
      void wave(vec2 d, float len, float steep, float speed, vec3 p, inout vec3 disp, inout vec3 n) {
        float k = 6.2831853 / len, a = steep / k;
        float f = k * (dot(d, p.xz) - speed * uTime);
        float s = sin(f), c = cos(f);
        disp += vec3(d.x * a * c, a * s, d.y * a * c);
        n -= vec3(d.x * steep * c, steep * s, d.y * steep * c);
      }
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vec3 disp = vec3(0.0), n = vec3(0.0, 1.0, 0.0);
        // the river flows toward +z; shorter waves cross it at an angle
        wave(normalize(vec2(0.18, 1.0)), 13.0, 0.085, 2.6, w.xyz, disp, n);
        wave(normalize(vec2(-0.42, 1.0)), 7.1, 0.075, 2.1, w.xyz, disp, n);
        // the two short waves fade out where the mesh gets too coarse to carry them
        float near = 1.0 - smoothstep(30.0, 46.0, abs(w.z));
        wave(normalize(vec2(0.75, 0.66)), 4.3, 0.06 * near, 1.5, w.xyz, disp, n);
        wave(normalize(vec2(-0.85, 0.5)), 3.1, 0.045 * near, 1.2, w.xyz, disp, n);
        vCrest = disp.y;
        w.xyz += disp;
        vW = w.xyz; vN = normalize(n); vBank = aBank;
        vec4 mv = viewMatrix * w;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 deep, shallow, rock, fogOut, uSunDir, uSkyTop, uSkyMid, uSkyHor, uSunCol, uPier;
      uniform float fogNear, fogFar, uTime, uLite;
      uniform sampler2D uNoise;
      varying vec3 vW; varying vec3 vN; varying float vCrest; varying float vBank; varying float vDepth;
      ${SKY_GLSL}
      void main(){
        // small ripples: two layers of the slope field sliding past each other with the flow
        vec2 r1 = texture2D(uNoise, vW.xz * 0.085 + vec2(0.01, -0.055) * uTime).rg - 0.5;
        vec2 r2 = uLite < 0.5 ? texture2D(uNoise, vW.xz * 0.23 + vec2(-0.03, -0.11) * uTime).rg - 0.5 : r1.yx;
        float dist = distance(cameraPosition, vW);
        float calm = 1.0 - smoothstep(60.0, 220.0, dist);            // far water goes smooth instead of shimmering
        vec3 n = normalize(vN + vec3(r1.x + r2.x * 0.6, 0.0, r1.y + r2.y * 0.6) * (0.55 * calm + 0.08));
        vec3 v = normalize(cameraPosition - vW);
        float nv = max(dot(n, v), 0.0);
        float fres = 0.02 + 0.98 * pow(1.0 - nv, 5.0);

        // distance to the nearer cliff foot and to the pier
        float dBank = vBank;                                       // metres to the nearer cliff foot (from the mesh)
        float dPier = mix(99.0, length((vW.xz - uPier.xy) * vec2(1.0, 0.52)) - 3.1, uPier.z);
        float grain = texture2D(uNoise, vW.xz * 0.16 + vec2(0.0, -0.09) * uTime).b;

        // body colour: shallow and green near the edges, deep in the channel
        float depthK = smoothstep(0.0, 9.0, min(dBank, dPier + 1.0));
        vec3 body = mix(shallow, deep, depthK * 0.85);
        body *= 0.78 + 0.3 * clamp(n.x * 1.6 + n.z * 1.2 + 0.5, 0.0, 1.0);

        // reflection: the sky, with the cliffs standing in for it near the banks
        vec3 rd = reflect(-v, n); rd.y = abs(rd.y);
        vec3 refl = skyColor(rd, uSkyTop, uSkyMid, uSkyHor);
        float wall = smoothstep(11.0, 0.5, dBank) * (1.0 - smoothstep(0.25, 0.75, rd.y));
        refl = mix(refl, rock * 0.75, wall * 0.8);
        float sd = max(dot(rd, uSunDir), 0.0);
        vec3 glint = uSunCol * ((uLite < 0.5 ? pow(sd, 420.0) * 2.2 : 0.0) + pow(sd, 36.0) * 0.14) * (1.0 - wall);

        vec3 col = mix(body, refl, fres) + glint;

        // foam: at the banks and the pier, and a little on the wave crests
        float edge = min(dBank, dPier);
        float foam = smoothstep(0.75, -0.1, edge + (grain - 0.5) * 1.5) * 0.85;
        foam = max(foam, smoothstep(0.6, 0.78, grain) * smoothstep(2.8, 0.3, edge) * 0.6);
        foam = max(foam, smoothstep(0.2, 0.34, vCrest) * smoothstep(0.5, 0.72, grain) * 0.55 * calm);
        col = mix(col, vec3(0.93, 0.97, 0.95), clamp(foam, 0.0, 1.0) * 0.74);

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        // fog the way the built-in materials do it: by view depth, after the colour conversion
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogOut, smoothstep(fogNear, fogFar, vDepth));
      }`,
  });
}

// Water mesh for the rich look: fine near the bridge (the waves need vertices), coarse far away.
export function richWaterGeometry(x0, x1, zEnd, bankDist) {
  const xs = [], zs = [];
  const nx = Math.round((x1 - x0) / 1.0);
  for (let i = 0; i <= nx; i++) xs.push(x0 + (x1 - x0) * i / nx);
  let z = 0;
  const half = [0];
  while (z < zEnd) { z += z < 46 ? 1.0 : z < 120 ? 2.8 : 9.5; half.push(Math.min(z, zEnd)); }
  for (let i = half.length - 1; i > 0; i--) zs.push(-half[i]);
  for (const h of half) zs.push(h);
  const pos = new Float32Array(xs.length * zs.length * 3), idx = [];
  let p = 0;
  for (const zz of zs) for (const xx of xs) { pos[p++] = xx; pos[p++] = WATER_Y; pos[p++] = zz; }
  const W = xs.length;
  for (let j = 0; j < zs.length - 1; j++) for (let i = 0; i < W - 1; i++) {
    const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  // signed distance from each vertex to the nearer cliff foot (negative = behind the cliff)
  const bank = new Float32Array(xs.length * zs.length);
  let q = 0;
  for (const zz of zs) for (const xx of xs) bank[q++] = bankDist(xx, zz);
  g.setAttribute('aBank', new THREE.BufferAttribute(bank, 1));
  g.setIndex(idx);
  return g;
}

export { SKY_GLSL };
