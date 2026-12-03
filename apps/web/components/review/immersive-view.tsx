"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { Compass, Glasses, Headphones, LocateFixed } from "lucide-react";
import { cn } from "@/lib/utils";
import { PROJECTIONS, eyeUv, sphereArc, type Eye, type Projection } from "@/lib/immersive";

interface ImmersiveViewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  projection: Exclude<Projection, "flat">;
  onTogglePlay: () => void;
}

const MIN_FOV = 30;
const MAX_FOV = 100;
const DEG = Math.PI / 180;

// createMediaElementSource can only be called once per element, so the graph outlives this view.
interface AudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  renderer?: { input: AudioNode; output: AudioNode; setRotationMatrix4(m: ArrayLike<number>): void };
}
const audioGraphs = new WeakMap<HTMLMediaElement, AudioGraph>();

function sphereMesh(projection: Exclude<Projection, "flat">, texture: THREE.Texture, eye: Eye | null) {
  const info = PROJECTIONS[projection];
  const { phiStart, phiLength } = sphereArc(info.span);
  const geometry = new THREE.SphereGeometry(500, 96, 48, phiStart, phiLength);
  geometry.scale(-1, 1, 1);
  const { scaleU, offsetU, scaleV, offsetV } = eyeUv(info.layout, eye ?? "left");
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * scaleU + offsetU, uv.getY(i) * scaleV + offsetV);
  }
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
  mesh.rotation.y = -Math.PI / 2;
  // three.js routes layer 1 to the left eye and layer 2 to the right one in WebXR.
  if (eye) mesh.layers.set(eye === "left" ? 1 : 2);
  return mesh;
}

// Device orientation to camera quaternion, as three.js's former DeviceOrientationControls did it.
function orientationQuaternion(e: DeviceOrientationEvent, out: THREE.Quaternion) {
  const screenAngle = (screen.orientation?.angle ?? 0) * DEG;
  out.setFromEuler(new THREE.Euler((e.beta ?? 0) * DEG, (e.alpha ?? 0) * DEG, -(e.gamma ?? 0) * DEG, "YXZ"));
  out.multiply(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2));
  out.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -screenAngle));
  return out;
}

export function ImmersiveView({ videoRef, projection, onTogglePlay }: ImmersiveViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const view = useRef({ yaw: 0, pitch: 0, fov: 75 });
  const gyroRef = useRef<THREE.Quaternion | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const togglePlayRef = useRef(onTogglePlay);
  useEffect(() => {
    togglePlayRef.current = onTogglePlay;
  }, [onTogglePlay]);
  const [gyro, setGyro] = useState(false);
  const [spatial, setSpatial] = useState(false);
  const [vrSupported, setVrSupported] = useState(false);
  const [hasGyro, setHasGyro] = useState(false);

  useEffect(() => {
    navigator.xr?.isSessionSupported("immersive-vr").then(setVrSupported).catch(() => {});
    setHasGyro(typeof DeviceOrientationEvent !== "undefined" && navigator.maxTouchPoints > 0);
  }, []);

  // Scene, camera, render loop and look controls.
  useEffect(() => {
    const host = hostRef.current;
    const video = videoRef.current;
    if (!host || !video) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local");
    rendererRef.current = renderer;
    host.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = "none";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(view.current.fov, 1, 0.1, 1000);
    camera.layers.enable(1);
    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;    // VideoTexture only refreshes on newly presented frames, which a paused or seeked video never presents.
    const refresh = () => {
      if (video.readyState >= 2) texture.needsUpdate = true;
    };
    video.addEventListener("loadeddata", refresh);
    video.addEventListener("seeked", refresh);
    refresh();
    const stereo = PROJECTIONS[projection].layout !== "mono";
    const meshes = stereo
      ? [sphereMesh(projection, texture, "left"), sphereMesh(projection, texture, "right")]
      : [sphereMesh(projection, texture, null)];
    meshes.forEach((m) => scene.add(m));

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = host;
      if (!w || !h || renderer.xr.isPresenting) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    const yawQ = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    renderer.setAnimationLoop(() => {
      const v = view.current;
      // The XR eye cameras inherit this mask, so layer 1 (left eye) is only for the flat preview.
      if (renderer.xr.isPresenting) camera.layers.disable(1);
      else camera.layers.enable(1);
      if (camera.fov !== v.fov) {
        camera.fov = v.fov;
        camera.updateProjectionMatrix();
      }
      if (gyroRef.current) {
        camera.quaternion.copy(yawQ.setFromAxisAngle(yAxis, v.yaw * DEG)).multiply(gyroRef.current);
      } else {
        camera.rotation.set(v.pitch * DEG, v.yaw * DEG, 0, "YXZ");
      }
      renderer.render(scene, camera);
      const graph = audioGraphs.get(video);
      if (graph?.renderer) {
        const eyes = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
        eyes.updateMatrixWorld();
        graph.renderer.setRotationMatrix4(eyes.matrixWorld.elements);
      }
    });

    // Drag to look, wheel and pinch to zoom. A drag must not also toggle playback.
    const pointers = new Map<number, { x: number; y: number }>();
    let dragged = false;
    let pinch = 0;
    const el = renderer.domElement;
    const onDown = (e: PointerEvent) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
      if (pointers.size === 1) dragged = false;
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const v = view.current;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const before = Math.hypot(a.x - b.x, a.y - b.y);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [c, d] = [...pointers.values()];
        const after = Math.hypot(c.x - d.x, c.y - d.y);
        if (pinch && before) v.fov = THREE.MathUtils.clamp(v.fov * (before / after), MIN_FOV, MAX_FOV);
        pinch = after;
        dragged = true;
        return;
      }
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) dragged = true;
      const degPerPx = v.fov / el.clientHeight;
      v.yaw += dx * degPerPx;
      v.pitch = THREE.MathUtils.clamp(v.pitch + dy * degPerPx, -89, 89);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      pinch = 0;
    };
    const onClick = (e: MouseEvent) => {
      if (dragged) e.stopPropagation();
      dragged = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      v.fov = THREE.MathUtils.clamp(v.fov + e.deltaY * 0.05, MIN_FOV, MAX_FOV);
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("click", onClick);
    el.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      ro.disconnect();
      video.removeEventListener("loadeddata", refresh);
      video.removeEventListener("seeked", refresh);
      renderer.setAnimationLoop(null);
      void renderer.xr.getSession()?.end().catch(() => {});
      meshes.forEach((m) => {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      });
      texture.dispose();
      renderer.dispose();
      el.remove();
      rendererRef.current = null;
    };
  }, [videoRef, projection]);

  // Gyroscope look; the drag yaw stays as an offset on top of it.
  useEffect(() => {
    if (!gyro) {
      gyroRef.current = null;
      return;
    }
    const q = new THREE.Quaternion();
    const onOrientation = (e: DeviceOrientationEvent) => {
      if (e.alpha == null) return;
      gyroRef.current = orientationQuaternion(e, q);
    };
    window.addEventListener("deviceorientation", onOrientation);
    return () => {
      window.removeEventListener("deviceorientation", onOrientation);
      gyroRef.current = null;
    };
  }, [gyro]);

  // Spatial audio: route the element through an Omnitone FOA renderer while on.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !spatial) return;
    let cancelled = false;
    let graph = audioGraphs.get(video);
    if (!graph) {
      const ctx = new AudioContext();
      graph = { ctx, source: ctx.createMediaElementSource(video) };
      audioGraphs.set(video, graph);
    }
    const g = graph;
    void g.ctx.resume();
    void import("omnitone").then(async ({ default: Omnitone }) => {
      const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
      const renderer = Omnitone.createFOARenderer(g.ctx, {
        channelMap: isSafari ? [2, 0, 1, 3] : [0, 1, 2, 3],
      });
      await renderer.initialize();
      if (cancelled) return;
      g.source.disconnect();
      g.source.connect(renderer.input);
      renderer.output.connect(g.ctx.destination);
      g.renderer = renderer;
    });
    return () => {
      cancelled = true;
      g.source.disconnect();
      g.renderer?.output.disconnect();
      g.renderer = undefined;
      g.source.connect(g.ctx.destination);
    };
  }, [videoRef, spatial]);

  const enableGyro = async () => {
    if (gyro) return setGyro(false);
    const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (D.requestPermission && (await D.requestPermission().catch(() => "denied")) !== "granted") return;
    view.current.yaw = 0;
    view.current.pitch = 0;
    setGyro(true);
  };

  const enterVr = async () => {
    const renderer = rendererRef.current;
    if (!renderer || !navigator.xr) return;
    const session = await navigator.xr.requestSession("immersive-vr", {
      optionalFeatures: ["local-floor"],
    });
    session.addEventListener("select", () => togglePlayRef.current());
    await renderer.xr.setSession(session);
    videoRef.current?.play().catch(() => {});
  };

  const resetView = () => {
    view.current = { yaw: 0, pitch: 0, fov: 75 };
  };

  const button =
    "flex h-8 w-8 items-center justify-center rounded-md bg-black/60 text-white/70 hover:text-white transition-colors";

  return (
    <div ref={hostRef} className="absolute inset-0 cursor-grab active:cursor-grabbing">
      <div className="absolute top-2 right-2 z-10 flex gap-1.5" onClick={(e) => e.stopPropagation()}>
        <button className={button} onClick={resetView} title="Reset view" aria-label="Reset view">
          <LocateFixed className="h-4 w-4" />
        </button>
        <button
          className={cn(button, spatial && "bg-accent text-white")}
          onClick={() => setSpatial((s) => !s)}
          title="Spatial audio (first-order ambisonics)"
          aria-label="Spatial audio"
          aria-pressed={spatial}
        >
          <Headphones className="h-4 w-4" />
        </button>
        {hasGyro && (
          <button
            className={cn(button, gyro && "bg-accent text-white")}
            onClick={enableGyro}
            title="Look around by moving the device"
            aria-label="Gyroscope"
            aria-pressed={gyro}
          >
            <Compass className="h-4 w-4" />
          </button>
        )}
        {vrSupported && (
          <button className={button} onClick={enterVr} title="Enter VR" aria-label="Enter VR">
            <Glasses className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
