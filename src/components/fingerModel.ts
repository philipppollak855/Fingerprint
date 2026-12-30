import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_URL = `${import.meta.env.BASE_URL}models/finger.glb`;
const HEIGHT = 4.8;
const CENTER_Y = -0.7;
/** Turns the scanned model so that its volar pad faces +Z, tip up */
const MODEL_YAW = Math.PI;
const PAD_CENTER_Y = 0.45;

export interface FingerModel {
  geometry: THREE.BufferGeometry;
  skin: THREE.Texture | null;
  /** Cylinder the print is wrapped on, in geometry units */
  pad: { centerY: number; axisX: number; axisZ: number; radius: number };
}

export async function loadFingerModel(): Promise<FingerModel> {
  const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
  gltf.scene.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  gltf.scene.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh);
  });
  const mesh = meshes[0];
  if (!mesh) throw new Error('Modell ohne Oberfläche');
  const material = mesh.material as THREE.MeshStandardMaterial;

  const geometry = mesh.geometry.clone();
  // Quantized attributes cannot hold the transformed coordinates
  const source = geometry.getAttribute('position');
  const positions = new Float32Array(source.count * 3);
  for (let i = 0; i < source.count; i++) {
    positions.set([source.getX(i), source.getY(i), source.getZ(i)], i * 3);
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.deleteAttribute('normal');
  geometry.applyMatrix4(mesh.matrixWorld);
  geometry.rotateY(MODEL_YAW);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const center = box.getCenter(new THREE.Vector3());
  const scale = HEIGHT / (box.max.y - box.min.y);
  geometry.translate(-center.x, -center.y, -center.z);
  geometry.scale(scale, scale, scale);
  geometry.translate(0, CENTER_Y, 0);
  geometry.computeVertexNormals();

  // Cross section of the finger at pad height
  const p = geometry.getAttribute('position');
  const slice = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(p, i);
    if (Math.abs(point.y - PAD_CENTER_Y) < 0.1) slice.expandByPoint(point);
  }
  const middle = slice.getCenter(new THREE.Vector3());
  return {
    geometry,
    skin: material.map,
    pad: {
      centerY: PAD_CENTER_Y,
      axisX: middle.x,
      axisZ: middle.z,
      radius: (slice.max.x - slice.min.x) / 2,
    },
  };
}

export interface PrintUniforms {
  uInk: { value: THREE.Texture | null };
  /** arc width, height, centre height, unused */
  uBox: { value: THREE.Vector4 };
  uAxis: { value: THREE.Vector3 };
  uLine: { value: THREE.Color };
  uStrength: { value: number };
  uBump: { value: number };
}

/** Wraps the print around the front of the pad as colour and relief, independent of the model's UVs */
export function createPrintMaterial(model: FingerModel) {
  const uniforms: PrintUniforms = {
    uInk: { value: null },
    uBox: { value: new THREE.Vector4(1, 1, model.pad.centerY, 0) },
    uAxis: { value: new THREE.Vector3(model.pad.axisX, model.pad.axisZ, model.pad.radius) },
    uLine: { value: new THREE.Color() },
    uStrength: { value: 0 },
    uBump: { value: 0 },
  };
  const material = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFinger;\nvarying float vFront;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinger = position;\nvFront = normal.z;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFinger;
varying float vFront;
uniform sampler2D uInk;
uniform vec4 uBox;
uniform vec3 uAxis;
uniform vec3 uLine;
uniform float uStrength;
uniform float uBump;
float printInk() {
  float angle = atan(vFinger.x - uAxis.x, vFinger.z - uAxis.y);
  vec2 at = vec2(angle * uAxis.z / uBox.x, (vFinger.y - uBox.z) / uBox.y) + 0.5;
  float rim = 1.0 - smoothstep(0.82, 1.08, length((at - 0.5) * 2.0));
  return texture2D(uInk, at).a * rim * smoothstep(0.05, 0.35, vFront);
}`,
      )
      .replace(
        '#include <map_fragment>',
        '#include <map_fragment>\nfloat ink = printInk();\ndiffuseColor.rgb = mix(diffuseColor.rgb, uLine, ink * uStrength);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 sx = dFdx(-vViewPosition);
  vec3 sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal);
  vec3 r2 = cross(normal, sx);
  float det = dot(sx, r1) * faceDirection;
  float h = ink * uBump;
  normal = normalize(abs(det) * normal - sign(det) * (dFdx(h) * r1 + dFdy(h) * r2));
}`,
      );
  };
  return { material, uniforms };
}
