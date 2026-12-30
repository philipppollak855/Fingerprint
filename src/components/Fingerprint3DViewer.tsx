import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  buildFingerMesh,
  inkFromRgba,
  padPlacement,
  printBox,
  zoomAround,
  type FingerMeshData,
} from '../utils/finger3d';
import {
  createPrintMaterial,
  loadFingerModel,
  type FingerModel,
  type PrintUniforms,
} from './fingerModel';

type SurfaceMode = 'skin' | 'engraving' | 'flat';

const TEXTURE_WIDTH = 2048;
/** Long edge of the print textures, as far as the graphics card allows */
const PRINT_SIZE = 4096;
/** The blurred relief carries no fine detail, so it stays small to save memory */
const RELIEF_SIZE = 2048;
const CAMERA_DISTANCE = 9;
const AXES = [
  { label: 'X', color: '#f87171', vector: [1, 0, 0] },
  { label: 'Y', color: '#4ade80', vector: [0, 1, 0] },
  { label: 'Z', color: '#60a5fa', vector: [0, 0, 1] },
] as const;

const homeRotation = () =>
  new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.12, -0.3, -0.28));

/** Rotation that turns the given model axis towards the viewer */
const axisRotation = (label: string) =>
  new THREE.Quaternion().setFromEuler(
    new THREE.Euler(label === 'Y' ? Math.PI / 2 : 0, label === 'X' ? -Math.PI / 2 : 0, 0),
  );

async function loadInk(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.min(1, PRINT_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const { ink, bounds } = inkFromRgba(data, canvas.width, canvas.height);
  const out = context.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < ink.length; i++) {
    out.data.set([255, 255, 255, Math.round(ink[i] * 255)], i * 4);
  }
  context.putImageData(out, 0, 0);
  return { canvas, bounds };
}

/** Colour map and ridge relief of the unrolled finger */
function paintTextures(
  mesh: FingerMeshData,
  print: Awaited<ReturnType<typeof loadInk>>,
  mode: SurfaceMode,
) {
  const width = TEXTURE_WIDTH;
  const height = Math.round((width * mesh.length) / 5.6);
  const create = () => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true })! };
  };

  const layer = create();
  const { bounds } = print;
  if (bounds) {
    const box = padPlacement(mesh, width, height, bounds.width / bounds.height);
    layer.context.drawImage(
      print.canvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      box.x,
      box.y,
      box.width,
      box.height,
    );
    // Fade the rim of the print into the surrounding skin
    layer.context.globalCompositeOperation = 'destination-in';
    layer.context.translate(box.x + box.width / 2, box.y + box.height / 2);
    layer.context.scale(box.width / 2, box.height / 2);
    const fade = layer.context.createRadialGradient(0, 0, 0.82, 0, 0, 1.12);
    fade.addColorStop(0, '#000');
    fade.addColorStop(1, 'rgba(0,0,0,0)');
    layer.context.fillStyle = fade;
    layer.context.fillRect(-width, -height, width * 2, height * 2);
  }
  const lines = layer.context.getImageData(0, 0, width, height).data;

  const color = create();
  const relief = create();
  color.context.fillStyle = mode === 'skin' ? '#c99479' : '#f4f1ea';
  color.context.fillRect(0, 0, width, height);
  if (mode === 'skin') {
    const blot = (x: number, y: number, rx: number, ry: number, rgb: string, alpha: number) => {
      const c = color.context;
      c.save();
      c.translate(x, y);
      c.scale(rx, ry);
      const gradient = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      gradient.addColorStop(0, `rgba(${rgb},${alpha})`);
      gradient.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = gradient;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    };
    const padY = height * (1 - mesh.padCenter / mesh.length);
    blot(width / 2, padY, width * 0.3, height * 0.28, '190,95,85', 0.35);
    // Nail on the back, split by the texture seam
    for (const x of [0, width]) {
      blot(x, height * 0.17, width * 0.13, height * 0.16, '232,176,166', 1);
      blot(x, height * 0.15, width * 0.09, height * 0.11, '240,196,188', 0.9);
    }
    // Creases of the end joint
    color.context.strokeStyle = 'rgba(120,66,52,0.4)';
    color.context.lineWidth = 5;
    for (const [offset, dip] of [
      [1.35, 26],
      [1.47, 14],
    ]) {
      const y = padY + (offset / mesh.length) * height;
      color.context.beginPath();
      color.context.moveTo(width * 0.22, y - dip);
      color.context.quadraticCurveTo(width / 2, y + dip, width * 0.78, y - dip);
      color.context.stroke();
    }
  }

  const colorData = color.context.getImageData(0, 0, width, height);
  const reliefData = relief.context.createImageData(width, height);
  const line = mode === 'skin' ? [112, 62, 50] : [12, 12, 12];
  const strength = mode === 'skin' ? 0.62 : 1;
  let noise = 1;
  for (let i = 0; i < width * height; i++) {
    noise = (noise * 16807) % 2147483647;
    const grain = mode === 'skin' ? (noise % 15) - 7 : 0;
    const amount = lines[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) {
      const base = colorData.data[i * 4 + c] + grain;
      colorData.data[i * 4 + c] = base + (line[c] - base) * amount * strength;
    }
    const level = 90 + amount * 160 + grain;
    reliefData.data.set([level, level, level, 255], i * 4);
  }
  color.context.putImageData(colorData, 0, 0);
  relief.context.putImageData(reliefData, 0, 0);
  return { color: color.canvas, relief: relief.canvas };
}

/** The print alone, enlarged with smooth edges; `blur` is in pixels at 2048 */
function enlargePrint(print: Awaited<ReturnType<typeof loadInk>>, blur: number, size = RELIEF_SIZE) {
  const bounds = print.bounds ?? { x: 0, y: 0, width: 1, height: 1 };
  const scale = size / Math.max(bounds.width, bounds.height);
  // A clear border keeps clamped texture lookups outside the print empty
  const border = Math.round(size / 128);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bounds.width * scale) + 2 * border;
  canvas.height = Math.round(bounds.height * scale) + 2 * border;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.filter = `blur(${(blur * size) / 2048}px)`;
  if (print.bounds) {
    context.drawImage(
      print.canvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      border,
      border,
      canvas.width - 2 * border,
      canvas.height - 2 * border,
    );
  }
  return canvas;
}

/** Flat view of the print: dark lines on white */
function flatPrint(print: Awaited<ReturnType<typeof loadInk>>) {
  const canvas = enlargePrint(print, 1);
  const context = canvas.getContext('2d')!;
  context.filter = 'none';
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = '#0c0c0c';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

function paintScan(
  material: THREE.MeshStandardMaterial,
  scan: NonNullable<SceneHandle['scan']>,
  print: Awaited<ReturnType<typeof loadInk>>,
  mode: SurfaceMode,
  maxTextureSize: number,
) {
  // The border comes on top of the print's long edge
  const size = Math.min(PRINT_SIZE, maxTextureSize) - 64;
  const sharp = enlargePrint(print, 1.5, size);
  const { radius, tipY } = scan.pad;
  const { width, height, centerY } = printBox(radius, sharp.width / sharp.height, tipY);
  const texture = (canvas: HTMLCanvasElement) => {
    const result = new THREE.CanvasTexture(canvas);
    result.anisotropy = scan.maxAnisotropy;
    result.minFilter = THREE.LinearMipmapLinearFilter;
    return result;
  };
  const ink = texture(sharp);
  const relief = texture(enlargePrint(print, 6));
  (material.userData.ink as THREE.Texture | undefined)?.dispose();
  (material.userData.relief as THREE.Texture | undefined)?.dispose();
  material.userData.ink = ink;
  material.userData.relief = relief;

  const skin = mode === 'skin';
  scan.uniforms.uInk.value = ink;
  scan.uniforms.uHeight.value = relief;
  const texel = (2 * size) / 2048;
  scan.uniforms.uTexel.value.set(texel / sharp.width, texel / sharp.height);
  scan.uniforms.uBox.value.set(width, height, centerY, 0);
  scan.uniforms.uLine.value.set(skin ? '#5a2f26' : '#0c0c0c');
  scan.uniforms.uStrength.value = skin ? 0.65 : 1;
  scan.uniforms.uBump.value = skin ? 0.01 : 0.004;
  // The skin texture belongs to the model and stays disposable through the material
  material.map = skin ? scan.skin : null;
  material.color.set(skin ? '#ffffff' : '#f4f1ea');
  material.needsUpdate = true;
}

function createLabel(text: string, color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.font = 'bold 48px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 32, 34);
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true }),
  );
  sprite.scale.setScalar(0.38);
  return sprite;
}

/** Axes and gimbal rings with tick marks, turning with the finger */
function createGimbal() {
  const group = new THREE.Group();
  const radius = 2.25;
  AXES.forEach(({ label, color, vector }) => {
    const axis = new THREE.Vector3(...vector);
    const side = new THREE.Vector3(vector[2], vector[0], vector[1]);
    const up = new THREE.Vector3().crossVectors(axis, side);
    const at = (angle: number, r: number) =>
      side
        .clone()
        .multiplyScalar(Math.cos(angle) * r)
        .addScaledVector(up, Math.sin(angle) * r);
    const points: THREE.Vector3[] = [];
    for (let i = 0; i < 180; i++) {
      const angle = (i / 180) * Math.PI * 2;
      points.push(at(angle, radius), at(((i + 1) / 180) * Math.PI * 2, radius));
      if (i % 3 === 0) points.push(at(angle, radius), at(angle, radius - (i % 15 ? 0.07 : 0.15)));
    }
    points.push(axis.clone().multiplyScalar(-radius), axis.clone().multiplyScalar(radius));
    group.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }),
      ),
    );
    const sprite = createLabel(label, color);
    sprite.position.copy(axis).multiplyScalar(radius + 0.28);
    group.add(sprite);
  });
  return group;
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((object) => {
    const { geometry, material } = object as THREE.Mesh;
    geometry?.dispose();
    for (const entry of Array.isArray(material) ? material : material ? [material] : []) {
      const textured = entry as THREE.MeshStandardMaterial;
      textured.map?.dispose();
      textured.bumpMap?.dispose();
      (entry.userData.ink as THREE.Texture | undefined)?.dispose();
      (entry.userData.relief as THREE.Texture | undefined)?.dispose();
      entry.dispose();
    }
  });
}

interface SceneHandle {
  model: THREE.Group;
  gimbal: THREE.Group;
  material: THREE.MeshStandardMaterial;
  camera: THREE.PerspectiveCamera;
  meshData: FingerMeshData;
  /** Set once the scanned finger replaced the generated one */
  scan: (FingerModel & { uniforms: PrintUniforms; maxAnisotropy: number }) | null;
  maxTextureSize: number;
  /** Changes the camera distance while the surface under the screen point stays put */
  zoomAt: (factor: number, clientX?: number, clientY?: number) => void;
  /** Moves the view by screen pixels */
  pan: (dx: number, dy: number) => void;
  render: () => void;
}

export default function Fingerprint3DViewer({
  imageUrl,
  className = '',
}: {
  /** Finished print: dark lines on white or on transparency */
  imageUrl: string;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneHandle | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const [mode, setMode] = useState<SurfaceMode>('skin');
  const [showGimbal, setShowGimbal] = useState(true);
  const [rotation, setRotation] = useState(homeRotation);
  const [error, setError] = useState('');
  const [flatUrl, setFlatUrl] = useState('');
  const [flatZoom, setFlatZoom] = useState(false);
  const [modelState, setModelState] = useState<'loading' | 'scan' | 'generated'>('loading');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setError('3D-Darstellung wird auf diesem Gerät nicht unterstützt (WebGL fehlt).');
      return;
    }
    // Supersampling keeps the fine ridges smooth
    renderer.setPixelRatio(Math.min(3, Math.max(2, window.devicePixelRatio || 1)));
    renderer.domElement.style.display = 'block';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
    camera.position.set(0, 0, CAMERA_DISTANCE);

    scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x2a1c16, 1.1));
    // Grazing key light brings out the ridge relief
    const key = new THREE.DirectionalLight(0xfff1e4, 2.2);
    key.position.set(-5, 3, 3);
    const rim = new THREE.DirectionalLight(0x8fb4ff, 0.9);
    rim.position.set(5, 1, -2);
    scene.add(key, rim);

    const grid = new THREE.GridHelper(30, 40, 0x3b4a5c, 0x26313f);
    grid.position.y = -3.4;
    scene.add(grid);

    const meshData = buildFingerMesh();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(meshData.positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(meshData.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute('normal');
    for (let row = 0; row < meshData.rows; row++) {
      const a = row * meshData.columns;
      const b = a + meshData.columns - 1;
      const normal = new THREE.Vector3()
        .fromBufferAttribute(normals, a)
        .add(new THREE.Vector3().fromBufferAttribute(normals, b))
        .normalize();
      normals.setXYZ(a, normal.x, normal.y, normal.z);
      normals.setXYZ(b, normal.x, normal.y, normal.z);
    }

    const material = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0 });
    const model = new THREE.Group();
    const gimbal = createGimbal();
    const finger = new THREE.Mesh(geometry, material);
    finger.visible = false;
    model.add(finger, gimbal);
    model.position.y = 0.3;
    model.quaternion.copy(homeRotation());
    scene.add(model);

    const render = () => renderer.render(scene, camera);
    const resize = () => {
      const width = host.clientWidth || 1;
      const height = host.clientHeight || 1;
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = width / height;
      // Keep the whole finger visible in narrow portrait views
      camera.zoom = Math.min(1, camera.aspect * 1.25);
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    const raycaster = new THREE.Raycaster();
    const clampPan = () => {
      camera.position.x = THREE.MathUtils.clamp(camera.position.x, -3, 3);
      camera.position.y = THREE.MathUtils.clamp(camera.position.y, -3.5, 3.5);
    };
    /** World units per screen pixel at the given distance */
    const pixelSize = (distance: number) =>
      (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) /
      camera.zoom /
      (host.clientHeight || 1);
    const zoomAt: SceneHandle['zoomAt'] = (factor, clientX, clientY) => {
      const z = camera.position.z;
      const next = THREE.MathUtils.clamp(z * factor, 1.8, 18);
      if (clientX !== undefined && clientY !== undefined) {
        const rect = host.getBoundingClientRect();
        const dx = clientX - rect.left - rect.width / 2;
        const dy = clientY - rect.top - rect.height / 2;
        camera.updateMatrixWorld();
        raycaster.setFromCamera(
          new THREE.Vector2((2 * dx) / rect.width, (-2 * dy) / rect.height),
          camera,
        );
        const depth = raycaster.intersectObject(finger)[0]?.point.z ?? 0;
        const x = camera.position.x + dx * pixelSize(z - depth);
        const y = camera.position.y - dy * pixelSize(z - depth);
        const ratio = (next - depth) / (z - depth);
        camera.position.x = zoomAround(camera.position.x, x, ratio);
        camera.position.y = zoomAround(camera.position.y, y, ratio);
        clampPan();
      }
      camera.position.z = next;
      render();
    };
    const pan: SceneHandle['pan'] = (dx, dy) => {
      const scale = pixelSize(camera.position.z);
      camera.position.x -= dx * scale;
      camera.position.y += dy * scale;
      clampPan();
      render();
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(Math.exp(event.deltaY * 0.001), event.clientX, event.clientY);
    };
    host.addEventListener('wheel', onWheel, { passive: false });

    const handle: SceneHandle = {
      model,
      gimbal,
      material,
      camera,
      meshData,
      scan: null,
      maxTextureSize: renderer.capabilities.maxTextureSize,
      zoomAt,
      pan,
      render,
    };
    sceneRef.current = handle;
    resize();

    loadFingerModel()
      .then((scan) => {
        if (sceneRef.current !== handle) return;
        const print = createPrintMaterial(scan);
        finger.geometry.dispose();
        finger.material.dispose();
        finger.geometry = scan.geometry;
        finger.material = print.material;
        finger.visible = true;
        handle.material = print.material;
        handle.scan = {
          ...scan,
          uniforms: print.uniforms,
          maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
        };
        setModelState('scan');
      })
      .catch((reason) => {
        console.warn('Fingermodell nicht ladbar, nutze das berechnete Modell.', reason);
        if (sceneRef.current !== handle) return;
        finger.visible = true;
        setModelState('generated');
      });

    return () => {
      sceneRef.current = null;
      observer.disconnect();
      host.removeEventListener('wheel', onWheel);
      disposeObject(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  useEffect(() => {
    if (mode !== 'flat') return;
    let cancelled = false;
    setFlatUrl('');
    setError('');
    loadInk(imageUrl)
      .then((print) => {
        if (cancelled) return;
        if (!print.bounds) setError('Im Ergebnisbild wurden keine Linien gefunden.');
        setFlatUrl(flatPrint(print));
      })
      .catch(() => {
        if (!cancelled) setError('Das Ergebnisbild konnte nicht geladen werden.');
      });
    return () => {
      cancelled = true;
    };
  }, [imageUrl, mode]);

  useEffect(() => {
    // Without WebGL the message from the scene setup stays
    if (!sceneRef.current || modelState === 'loading' || mode === 'flat') return;
    let cancelled = false;
    setError('');
    loadInk(imageUrl)
      .then((print) => {
        const handle = sceneRef.current;
        if (cancelled || !handle) return;
        if (!print.bounds) setError('Im Ergebnisbild wurden keine Linien gefunden.');
        const { scan } = handle;
        if (scan) {
          paintScan(handle.material, scan, print, mode, handle.maxTextureSize);
          handle.render();
          return;
        }
        const textures = paintTextures(handle.meshData, print, mode);
        const map = new THREE.CanvasTexture(textures.color);
        map.colorSpace = THREE.SRGBColorSpace;
        map.anisotropy = 8;
        const bumpMap = new THREE.CanvasTexture(textures.relief);
        bumpMap.anisotropy = 8;
        handle.material.map?.dispose();
        handle.material.bumpMap?.dispose();
        handle.material.map = map;
        handle.material.bumpMap = bumpMap;
        handle.material.bumpScale = mode === 'skin' ? 2.2 : 0.6;
        handle.material.needsUpdate = true;
        handle.render();
      })
      .catch(() => {
        if (!cancelled) setError('Das Ergebnisbild konnte nicht geladen werden.');
      });
    return () => {
      cancelled = true;
    };
  }, [imageUrl, mode, modelState]);

  useEffect(() => {
    const handle = sceneRef.current;
    if (!handle) return;
    handle.model.quaternion.copy(rotation);
    handle.gimbal.visible = showGimbal;
    handle.render();
  }, [rotation, showGimbal]);

  /** Turns around screen axes, so every drag direction feels the same in any pose */
  const rotate = useCallback((x: number, y: number, z: number) => {
    setRotation((current) =>
      new THREE.Quaternion()
        .setFromEuler(new THREE.Euler(x, y, z))
        .multiply(current)
        .normalize(),
    );
  }, []);

  const reset = () => {
    setRotation(homeRotation());
    const handle = sceneRef.current;
    if (!handle) return;
    handle.camera.position.set(0, 0, CAMERA_DISTANCE);
    handle.render();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = { x: event.clientX, y: event.clientY };
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    pointers.set(event.pointerId, next);
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      const midX = (next.x + other.x) / 2;
      const midY = (next.y + other.y) / 2;
      sceneRef.current?.pan((next.x - previous.x) / 2, (next.y - previous.y) / 2);
      if (before > 0 && after > 0) sceneRef.current?.zoomAt(before / after, midX, midY);
      const twist =
        Math.atan2(previous.y - other.y, previous.x - other.x) -
        Math.atan2(next.y - other.y, next.x - other.x);
      rotate(0, 0, Math.atan2(Math.sin(twist), Math.cos(twist)));
    } else if (event.shiftKey || event.buttons & 6) {
      // Right or middle button, or Shift
      sceneRef.current?.pan(next.x - previous.x, next.y - previous.y);
    } else {
      rotate((next.y - previous.y) * 0.01, (next.x - previous.x) * 0.01, 0);
    }
  };

  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
  };

  const button = (active: boolean) =>
    `rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
      active ? 'bg-white text-[#0f1720]' : 'text-white/80 hover:bg-white/10'
    }`;

  return (
    <div
      className={`relative h-full min-h-[260px] w-full select-none overflow-hidden ${className}`}
      style={{ background: 'radial-gradient(circle at 50% 40%, #233244 0%, #0f1720 70%)' }}
      // The surrounding viewers have their own drag handlers
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div
        ref={hostRef}
        data-testid="finger-3d-viewport"
        role="application"
        aria-label="3D-Finger: ziehen oder Pfeiltasten zum Drehen, rechte Maustaste oder zwei Finger zum Verschieben, Mausrad zum Zoomen"
        title="Ziehen: drehen · Rechtsklick/Umschalt + Ziehen: verschieben · Mausrad: zoomen"
        tabIndex={0}
        className="absolute inset-0 cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={release}
        onPointerCancel={release}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          const step = 0.12;
          const turns: Record<string, [number, number, number]> = {
            ArrowUp: [-step, 0, 0],
            ArrowDown: [step, 0, 0],
            ArrowLeft: [0, -step, 0],
            ArrowRight: [0, step, 0],
          };
          const turn = turns[event.key];
          if (!turn) return;
          event.preventDefault();
          event.stopPropagation();
          rotate(...turn);
        }}
      />

      {mode === 'flat' && (
        <div className="absolute inset-0 overflow-auto bg-white px-2 pb-2 pt-12">
          {flatUrl && (
            <img
              src={flatUrl}
              alt="Abgerollter Fingerabdruck"
              data-testid="finger-flat-print"
              draggable={false}
              onClick={() => setFlatZoom((v) => !v)}
              className={
                flatZoom
                  ? 'w-[250%] max-w-none cursor-zoom-out'
                  : 'h-full w-full cursor-zoom-in object-contain'
              }
            />
          )}
        </div>
      )}

      <div className="absolute left-2 top-2 flex gap-1 rounded-xl bg-black/45 p-1">
        <button type="button" className={button(mode === 'skin')} onClick={() => setMode('skin')}>
          Haut + Relief
        </button>
        <button
          type="button"
          className={button(mode === 'engraving')}
          onClick={() => setMode('engraving')}
        >
          Gravur-Kontrast
        </button>
        <button type="button" className={button(mode === 'flat')} onClick={() => setMode('flat')}>
          Abgerollt (2D)
        </button>
      </div>

      <svg
        viewBox="-42 -42 84 84"
        className={`absolute right-2 top-2 h-20 w-20 ${mode === 'flat' ? 'hidden' : ''}`}
      >
        {AXES.map(({ label, color, vector }) => {
          const v = new THREE.Vector3(...vector).applyQuaternion(rotation);
          return { label, color, v };
        })
          .sort((a, b) => a.v.z - b.v.z)
          .map(({ label, color, v }) => (
            <g
              key={label}
              role="button"
              tabIndex={0}
              aria-label={`Blick entlang der ${label}-Achse`}
              className="cursor-pointer"
              onClick={() => setRotation(axisRotation(label))}
              onKeyDown={(event) => event.key === 'Enter' && setRotation(axisRotation(label))}
            >
              <line x1={0} y1={0} x2={v.x * 28} y2={-v.y * 28} stroke={color} strokeWidth={2.5} />
              <circle cx={v.x * 30} cy={-v.y * 30} r={10} fill={color} />
              <text
                x={v.x * 30}
                y={-v.y * 30 + 4}
                textAnchor="middle"
                fontSize={11}
                fontWeight={700}
                fill="#0f1720"
              >
                {label}
              </text>
            </g>
          ))}
      </svg>

      <div
        className={`absolute bottom-2 left-2 right-2 flex-wrap justify-center gap-1 ${
          mode === 'flat' ? 'hidden' : 'flex'
        }`}
      >
        <div className="flex gap-1 rounded-xl bg-black/45 p-1">
          <button type="button" className={button(showGimbal)} onClick={() => setShowGimbal((v) => !v)}>
            Achsen
          </button>
          <button type="button" className={button(false)} onClick={() => rotate(0, 0, Math.PI / 12)}>
            ⟲ Rollen
          </button>
          <button type="button" className={button(false)} onClick={() => rotate(0, 0, -Math.PI / 12)}>
            ⟳ Rollen
          </button>
          <button type="button" className={button(false)} onClick={reset}>
            Ansicht zurücksetzen
          </button>
        </div>
      </div>

      {error && (
        <p className="absolute inset-x-6 top-1/2 rounded-xl bg-black/70 p-3 text-center text-xs text-white">
          {error}
        </p>
      )}
    </div>
  );
}
