"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { Minus, Move, Plus, RotateCcw } from "lucide-react";
import type { Part } from "./iot-gate-model";

type PartStatus = "idle" | "testing" | "passed" | "failed";

const STATUS_COLOR: Record<PartStatus, number> = {
  idle: 0x94a3b8,
  testing: 0xf59e0b,
  passed: 0x22c55e,
  failed: 0xef4444,
};

function roundedBox(width: number, height: number, depth: number, radius: number) {
  const shape = new THREE.Shape();
  const x = -width / 2;
  const y = -height / 2;
  shape.moveTo(x + radius, y);
  shape.lineTo(x + width - radius, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + radius);
  shape.lineTo(x + width, y + height - radius);
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  shape.lineTo(x + radius, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - radius);
  shape.lineTo(x, y + radius);
  shape.quadraticCurveTo(x, y, x + radius, y);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: Math.min(radius / 3, depth / 5), bevelThickness: Math.min(depth / 5, 0.035) });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

function addBox(group: THREE.Group, size: [number, number, number], color: number, position: [number, number, number], options: { radius?: number; metalness?: number; roughness?: number } = {}) {
  const geometry = options.radius ? roundedBox(...size, options.radius) : new THREE.BoxGeometry(...size);
  const material = new THREE.MeshStandardMaterial({ color, metalness: options.metalness ?? 0.18, roughness: options.roughness ?? 0.42 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addText(group: THREE.Group, text: string, position: [number, number, number], color = "#e2e8f0", fontSize = 20) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.font = `700 ${fontSize}px Inter, Arial, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = color;
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 20);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 0.4), material);
  mesh.position.set(...position);
  group.add(mesh);
}

function makeGateModel(statuses: Record<Part["id"], PartStatus>, scanSignal: "accepted" | "rejected" | null, gateId: string, keyLoaded: boolean) {
  const root = new THREE.Group();
  const units = new Map<Part["id"], THREE.Group>();
  const unit = (id: Part["id"]) => {
    const group = new THREE.Group();
    root.add(group);
    units.set(id, group);
    return group;
  };
  const shell = 0x153b31;
  const board = unit("board");
  addBox(board, [3.7, 2.15, 0.16], shell, [0, 0, 0], { radius: 0.12, roughness: 0.38 });
  addBox(board, [1.42, 1.12, 0.1], 0x0b1220, [-0.05, 0.05, 0.12], { radius: 0.08, roughness: 0.32 });
  addBox(board, [1.28, 0.88, 0.1], 0xb9c3cc, [-0.05, -0.03, 0.2], { radius: 0.035, metalness: 0.82, roughness: 0.28 });
  addText(board, "ESP-WROOM-32", [-0.05, -0.02, 0.255], "#263746", 16);
  addText(board, "2.4 GHz", [-0.05, -0.27, 0.255], "#405568", 11);
  addBox(board, [1.1, 0.18, 0.08], 0x0b1220, [-0.05, 0.57, 0.17], { radius: 0.025 });
  for (let index = 0; index < 7; index += 1) addBox(board, [0.12, 0.035, 0.025], 0xc58a36, [-0.48 + index * 0.14, 0.57, 0.22], { radius: 0.008, metalness: 0.65, roughness: 0.3 });
  addBox(board, [0.34, 0.38, 0.1], 0x141b25, [0.93, 0.42, 0.16], { radius: 0.035 });
  addText(board, "CP2102", [0.93, 0.42, 0.22], "#94a3b8", 10);
  addBox(board, [0.3, 0.25, 0.13], 0x252e38, [0.97, -0.38, 0.17], { radius: 0.025 });
  addText(board, "3V3", [0.97, -0.38, 0.24], "#cbd5e1", 10);
  addBox(board, [0.24, 0.24, 0.12], 0x252e38, [0.56, -0.48, 0.17], { radius: 0.02 });
  addBox(board, [0.24, 0.24, 0.12], 0x252e38, [0.26, -0.48, 0.17], { radius: 0.02 });
  addText(board, "EN", [0.56, -0.48, 0.24], "#f8fafc", 10);
  addText(board, "BOOT", [0.26, -0.48, 0.24], "#f8fafc", 9);
  const transistor = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.2, 24), new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35 }));
  transistor.rotation.x = Math.PI / 2;
  transistor.position.set(0.35, 0.72, 0.2);
  board.add(transistor);
  addBox(board, [0.28, 0.075, 0.06], 0xd6d3d1, [0.13, 0.72, 0.19], { radius: 0.02 });
  addText(board, "Q1 - BUZZER DRIVER", [0.55, 0.48, 0.18], "#d1fae5", 9);
  addBox(board, [0.34, 0.46, 0.23], 0xadb8c3, [-1.87, 0, 0.06], { radius: 0.055, metalness: 0.78, roughness: 0.3 });
  addBox(board, [0.16, 0.24, 0.08], 0x101820, [-1.72, 0, 0.13], { radius: 0.035 });
  addText(board, "USB", [-1.27, 0, 0.17], "#cbd5e1", 10);
  addText(board, "DOIT - ESP32 DEVKIT V1", [0.82, 0.86, 0.12], "#d1fae5", 13);
  addText(board, keyLoaded ? "SECURE BOOT - KEY OK" : "UART · I2C · GPIO", [0.72, -0.83, 0.12], "#bbf7d0", 11);
  addBox(board, [3.35, 0.13, 0.07], 0x101820, [0, 0.99, 0.1], { radius: 0.03 });
  addBox(board, [3.35, 0.13, 0.07], 0x101820, [0, -0.99, 0.1], { radius: 0.03 });
  for (let index = 0; index < 15; index += 1) {
    const x = -1.48 + index * 0.211;
    for (const y of [-1.03, 1.03]) {
      addBox(board, [0.075, 0.19, 0.1], 0xc18a45, [x, y, 0.12], { radius: 0.018, metalness: 0.72, roughness: 0.28 });
      addBox(board, [0.105, 0.08, 0.09], 0x111827, [x, y > 0 ? 0.91 : -0.91, 0.13], { radius: 0.012 });
    }
  }
  for (let index = 0; index < 4; index += 1) {
    for (const x of [-1.58, 1.58]) {
      const via = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.035, 20), new THREE.MeshStandardMaterial({ color: 0xe4b85e, metalness: 0.65, roughness: 0.32 }));
      via.rotation.x = Math.PI / 2;
      via.position.set(x, index < 2 ? -0.82 + index * 0.12 : 0.7 + (index - 2) * 0.12, 0.12);
      board.add(via);
    }
  }
  for (const x of [-1.55, 1.55]) for (const y of [-0.83, 0.83]) {
    const hole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 20), new THREE.MeshStandardMaterial({ color: 0xbbf7d0, metalness: 0.2 }));
    hole.rotation.x = Math.PI / 2;
    hole.position.set(x, y, 0.14);
    board.add(hole);
  }

  const scanner = unit("scanner");
  addBox(scanner, [1.72, 1.32, 0.12], 0x17659a, [-3.25, 0.22, -0.08], { radius: 0.08, roughness: 0.38 });
  addBox(scanner, [1.5, 1.02, 0.48], 0x111827, [-3.25, 0.26, 0.19], { radius: 0.13, roughness: 0.3 });
  addBox(scanner, [1.19, 0.64, 0.12], 0x020617, [-3.25, 0.3, 0.49], { radius: 0.1, roughness: 0.16 });
  const lens = (x: number, y: number, radius: number, color: number) => {
    const glass = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 18), new THREE.MeshPhysicalMaterial({ color, metalness: 0.35, roughness: 0.12, clearcoat: 0.8, clearcoatRoughness: 0.1 }));
    glass.position.set(x, y, 0.58);
    scanner.add(glass);
  };
  lens(-3.48, 0.34, 0.17, 0x172638);
  lens(-3.02, 0.34, 0.13, 0x07111d);
  addBox(scanner, [0.78, 0.04, 0.025], 0x34d399, [-3.25, -0.02, 0.57], { radius: 0.015, metalness: 0.25, roughness: 0.2 });
  addBox(scanner, [0.3, 0.26, 0.19], 0xf8fafc, [-2.31, 0.42, 0.01], { radius: 0.04 });
  for (let index = 0; index < 4; index += 1) addBox(scanner, [0.04, 0.09, 0.13], [0xc18a45, 0xc18a45, 0x64748b, 0x64748b][index], [-2.3, 0.33 + index * 0.06, 0.13], { radius: 0.008, metalness: 0.7 });
  for (const x of [-3.93, -2.57]) for (const y of [-0.28, 0.72]) {
    const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.035, 16), new THREE.MeshStandardMaterial({ color: 0xd5ad5e, metalness: 0.7 }));
    mount.rotation.x = Math.PI / 2;
    mount.position.set(x, y, 0.0);
    scanner.add(mount);
  }
  addText(scanner, "UART QR READER · 5V", [-3.25, -0.52, 0.0], "#e0f2fe", 12);

  const screen = unit("screen");
  addBox(screen, [2.35, 1.05, 0.12], 0x17659a, [0, 2.18, -0.04], { radius: 0.09, roughness: 0.35 });
  addBox(screen, [2.12, 0.76, 0.16], 0x111827, [0, 2.2, 0.09], { radius: 0.07, roughness: 0.24 });
  addBox(screen, [1.92, 0.59, 0.035], 0x031b24, [0, 2.22, 0.19], { radius: 0.025, roughness: 0.18 });
  addText(screen, scanSignal === "accepted" ? "ACCESS GRANTED" : scanSignal === "rejected" ? "ACCESS DENIED" : "SMARTQR READY", [0, 2.3, 0.215], scanSignal === "rejected" ? "#f87171" : scanSignal === "accepted" ? "#4ade80" : "#5eead4", 17);
  addText(screen, `${gateId || "GATE-01"} - ${keyLoaded ? "KEY OK" : "KEY PENDING"}`, [0, 2.05, 0.215], "#cbd5e1", 11);
  addBox(screen, [0.22, 0.1, 0.11], 0xc18a45, [-0.72, 1.62, 0.02], { radius: 0.02, metalness: 0.72 });
  addBox(screen, [0.22, 0.1, 0.11], 0xc18a45, [-0.24, 1.62, 0.02], { radius: 0.02, metalness: 0.72 });
  addBox(screen, [0.22, 0.1, 0.11], 0xc18a45, [0.24, 1.62, 0.02], { radius: 0.02, metalness: 0.72 });
  addBox(screen, [0.22, 0.1, 0.11], 0xc18a45, [0.72, 1.62, 0.02], { radius: 0.02, metalness: 0.72 });

  const motor = unit("motor");
  addBox(motor, [1.12, 0.68, 0.7], 0x1d4f91, [3.12, 0.23, 0], { radius: 0.11, roughness: 0.48 });
  addBox(motor, [0.94, 0.58, 0.14], 0x263f65, [3.12, 0.23, 0.37], { radius: 0.08, roughness: 0.42 });
  for (const y of [-0.24, 0.7]) {
    addBox(motor, [0.42, 0.2, 0.18], 0x1d4f91, [3.12, y, 0.03], { radius: 0.055 });
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.045, 16), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.78, roughness: 0.25 }));
    screw.rotation.x = Math.PI / 2;
    screw.position.set(3.12, y, 0.14);
    motor.add(screw);
  }
  addBox(motor, [0.16, 0.12, 0.08], 0x0f172a, [2.54, 0.04, 0.1], { radius: 0.025 });
  addBox(motor, [0.16, 0.12, 0.08], 0x0f172a, [2.54, 0.42, 0.1], { radius: 0.025 });
  addText(motor, "MG996R - METAL GEAR", [3.15, -0.22, 0.36], "#e2e8f0", 11);
  const pivot = new THREE.Group();
  pivot.position.set(2.77, 0.23, 0.58);
  motor.add(pivot);
  const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 24), new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.78, roughness: 0.2 }));
  axle.rotation.x = Math.PI / 2;
  pivot.add(axle);
  addBox(pivot, [0.64, 0.16, 0.11], 0xf8fafc, [0.36, 0, 0.015], { radius: 0.07, metalness: 0.52, roughness: 0.3 });
  addBox(pivot, [1.62, 0.13, 0.13], scanSignal === "accepted" ? 0x22c55e : 0xef4444, [1.22, 0, 0.06], { radius: 0.06 });
  for (let index = 0; index < 6; index += 1) addBox(pivot, [0.055, 0.14, 0.145], 0xffffff, [0.62 + index * 0.22, 0, 0.065], { radius: 0.015 });
  pivot.rotation.z = scanSignal === "accepted" ? -0.78 : 0;
  addText(motor, "SERVO BARRIER", [3.12, 0.86, 0.2], "#334155", 12);

  const buzzer = unit("buzzer");
  addBox(buzzer, [0.9, 0.9, 0.12], 0x17659a, [-3.05, -2.03, -0.06], { radius: 0.06 });
  const speaker = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.34, 0.42, 36), new THREE.MeshStandardMaterial({ color: 0x202833, roughness: 0.48 }));
  speaker.rotation.x = Math.PI / 2;
  speaker.position.set(-3.05, -2.03, 0.2);
  buzzer.add(speaker);
  const buzzerCap = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.045, 36), new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.65 }));
  buzzerCap.rotation.x = Math.PI / 2;
  buzzerCap.position.set(-3.05, -2.03, 0.43);
  buzzer.add(buzzerCap);
  for (let index = 0; index < 7; index += 1) {
    const angle = index / 7 * Math.PI * 2;
    const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.012, 10), new THREE.MeshBasicMaterial({ color: 0x05080d }));
    vent.rotation.x = Math.PI / 2;
    vent.position.set(-3.05 + Math.cos(angle) * 0.14, -2.03 + Math.sin(angle) * 0.14, 0.46);
    buzzer.add(vent);
  }
  addBox(buzzer, [0.035, 0.12, 0.03], 0xef4444, [-3.05, -1.88, 0.47], { radius: 0.01 });
  addText(buzzer, "+ 5V", [-3.05, -2.67, 0], "#e2e8f0", 10);
  for (const x of [-3.23, -2.87]) addBox(buzzer, [0.055, 0.18, 0.055], 0xc18a45, [x, -2.42, 0], { radius: 0.01, metalness: 0.65 });

  const led = unit("led");
  addBox(led, [1.55, 0.62, 0.11], 0x17659a, [0, -2.08, -0.05], { radius: 0.05 });
  const ledColor = scanSignal === "accepted" ? 0x22c55e : scanSignal === "rejected" ? 0xef4444 : 0xf59e0b;
  const lensBody = new THREE.Mesh(new THREE.SphereGeometry(0.24, 28, 20), new THREE.MeshPhysicalMaterial({ color: ledColor, emissive: ledColor, emissiveIntensity: 0.62, roughness: 0.2, transmission: 0.12, clearcoat: 0.8 }));
  lensBody.scale.set(1, 1, 0.72);
  lensBody.position.set(-0.18, -2.08, 0.28);
  led.add(lensBody);
  for (let index = 0; index < 4; index += 1) {
    const lead = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.38, 8), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.78, roughness: 0.25 }));
    lead.position.set(-0.33 + index * 0.1, -2.08, -0.18);
    led.add(lead);
  }
  for (const x of [0.36, 0.55, 0.74]) addBox(led, [0.13, 0.07, 0.07], 0xd6d3d1, [x, -2.08, 0.08], { radius: 0.02 });
  addText(led, "RGB - 4 PIN", [0, -2.53, 0.05], "#e2e8f0", 10);

  const power = unit("power");
  addBox(power, [1.65, 0.94, 0.13], 0x17659a, [3.02, -2.02, -0.05], { radius: 0.06 });
  addBox(power, [0.45, 0.44, 0.22], 0x171b21, [3.16, -2.02, 0.12], { radius: 0.035 });
  addText(power, "5V 3A", [3.16, -2.02, 0.245], "#f8fafc", 11);
  for (const x of [2.48, 3.66]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.25, 24), new THREE.MeshStandardMaterial({ color: 0x1f2937, metalness: 0.12, roughness: 0.4 }));
    cap.rotation.x = Math.PI / 2;
    cap.position.set(x, -2.02, 0.12);
    power.add(cap);
    addBox(power, [0.11, 0.035, 0.05], 0xcbd5e1, [x, -2.02, 0.26], { radius: 0.01, metalness: 0.65 });
  }
  addBox(power, [0.3, 0.19, 0.17], 0x333b44, [3.02, -1.72, 0.07], { radius: 0.025 });
  addBox(power, [0.32, 0.4, 0.22], 0x9ca3af, [2.2, -2.02, 0.02], { radius: 0.035, metalness: 0.76, roughness: 0.28 });
  addBox(power, [0.15, 0.23, 0.12], 0x111827, [2.27, -2.02, 0.06], { radius: 0.02 });
  addBox(power, [0.28, 0.48, 0.22], 0x15803d, [3.82, -2.02, 0.04], { radius: 0.035 });
  for (const y of [-2.17, -1.87]) {
    const terminal = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 16), new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.75, roughness: 0.24 }));
    terminal.position.set(3.82, y, 0.18);
    power.add(terminal);
  }
  addText(power, "USB-C 5V INPUT", [3.12, -2.56, 0.02], "#e0f2fe", 10);

  const wires = new THREE.Group();
  const route = (points: [number, number, number][], color: number, radius = 0.018) => {
    const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    const cable = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, radius, 8, false), new THREE.MeshStandardMaterial({ color, roughness: 0.48, metalness: 0.04 }));
    wires.add(cable);
  };
  // QR reader UART2: module TX -> ESP32 RX2 (GPIO16), module RX <- ESP32 TX2 (GPIO17).
  route([[-2.16, 0.39, 0.16], [-2.0, 0.39, 0.16], [-2.0, -1.45, 0.16], [-0.425, -1.45, 0.16], [-0.425, -1.08, 0.18]], 0x2563eb);
  route([[-2.16, 0.33, 0.16], [-1.91, 0.33, 0.16], [-1.91, -1.57, 0.16], [-0.214, -1.57, 0.16], [-0.214, -1.08, 0.18]], 0xeab308);
  route([[-2.16, 0.51, 0.16], [-2.42, 0.82, 0.16], [-2.42, 1.34, 0.16], [1.48, 1.34, 0.16], [1.48, 1.08, 0.18]], 0xdc2626);
  route([[-2.16, 0.45, 0.16], [-2.54, 0.82, 0.16], [-2.54, 1.53, 0.16], [1.27, 1.53, 0.16], [1.27, 1.08, 0.18]], 0x111827);
  // OLED: 3V3, GND, SDA (GPIO21), SCL (GPIO22), routed around the right edge.
  route([[-0.72, 1.62, 0.1], [-1.95, 1.62, 0.1], [-2.12, 1.42, 0.1], [-2.12, -1.82, 0.1], [-1.48, -1.82, 0.1], [-1.48, -1.08, 0.17]], 0x16a34a);
  route([[-0.24, 1.62, 0.1], [-2.2, 1.62, 0.1], [-2.3, 1.4, 0.1], [-2.3, -1.95, 0.1], [-1.27, -1.95, 0.1], [-1.27, -1.08, 0.17]], 0x111827);
  route([[0.24, 1.62, 0.1], [1.98, 1.62, 0.1], [2.12, 1.42, 0.1], [2.12, -2.02, 0.1], [0.63, -2.02, 0.1], [0.63, -1.08, 0.17]], 0x14b8a6);
  route([[0.72, 1.62, 0.1], [2.24, 1.62, 0.1], [2.34, 1.42, 0.1], [2.34, -2.15, 0.1], [1.27, -2.15, 0.1], [1.27, -1.08, 0.17]], 0xe2e8f0);
  // 5V converter feeds VIN and the servo separately; grounds share the return rail.
  route([[3.83, -2.02, 0.1], [4.15, -2.02, 0.1], [4.15, 1.4, 0.1], [1.48, 1.4, 0.1], [1.48, 1.08, 0.18]], 0xdc2626, 0.026);
  route([[3.83, -2.12, 0.1], [4.34, -2.12, 0.1], [4.34, 1.58, 0.1], [1.27, 1.58, 0.1], [1.27, 1.08, 0.18]], 0x111827, 0.026);
  // Servo PWM on GPIO18 with a dedicated 5V/GND pair from the converter.
  route([[2.54, 0.04, 0.12], [2.27, -0.18, 0.12], [2.27, -1.43, 0.12], [0.21, -1.43, 0.12], [0.21, -1.08, 0.18]], 0xf97316);
  route([[3.72, -1.91, 0.1], [3.95, -1.91, 0.1], [3.95, 0.92, 0.1], [2.52, 0.92, 0.1], [2.52, 0.48, 0.12]], 0xdc2626);
  route([[3.75, -2.24, 0.1], [4.05, -2.24, 0.1], [4.05, 0.76, 0.1], [2.42, 0.76, 0.1], [2.42, 0.3, 0.12]], 0x111827);
  // GPIO33 drives Q1; Q1 switches the 5V active buzzer so the ESP32 pin is protected.
  route([[-0.214, 1.08, 0.18], [-0.214, 0.84, 0.2], [0.05, 0.76, 0.24], [0.13, 0.72, 0.28]], 0x8b5cf6);
  route([[-3.23, -2.42, 0.03], [-3.38, -2.75, 0.03], [-2.0, -2.75, 0.03], [-2.0, -2.92, 0.03], [3.55, -2.92, 0.03], [3.55, -2.25, 0.1]], 0xdc2626);
  route([[-2.87, -2.42, 0.03], [-2.7, -2.56, 0.03], [-2.0, -2.56, 0.03], [-2.0, -2.42, 0.03], [2.05, -2.42, 0.03], [2.05, 0.55, 0.24], [0.35, 0.55, 0.24]], 0x111827);
  // One common-cathode RGB LED: R/G/B channels each pass through a resistor.
  route([[-0.48, -2.38, 0.16], [-0.48, -2.62, 0.16], [2.0, -2.62, 0.16], [2.0, 1.34, 0.16], [0.0, 1.34, 0.16], [0.0, 1.08, 0.18]], 0xef4444);
  route([[-0.16, -2.38, 0.16], [-0.16, -2.72, 0.16], [2.18, -2.72, 0.16], [2.18, 1.48, 0.16], [0.21, 1.48, 0.16], [0.21, 1.08, 0.18]], 0x22c55e);
  route([[0.16, -2.38, 0.16], [0.16, -2.82, 0.16], [2.36, -2.82, 0.16], [2.36, 1.62, 0.16], [0.42, 1.62, 0.16], [0.42, 1.08, 0.18]], 0x3b82f6);
  route([[0.48, -2.38, 0.16], [0.68, -2.56, 0.16], [0.68, -2.9, 0.16], [-2.48, -2.9, 0.16], [-2.48, -1.08, 0.16], [-1.27, -1.08, 0.18]], 0x111827);
  root.add(wires);
  for (const [id, group] of units) {
    const beaconColor = STATUS_COLOR[statuses[id]];
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 12), new THREE.MeshStandardMaterial({ color: beaconColor, emissive: beaconColor, emissiveIntensity: statuses[id] === "idle" ? 0.12 : 0.85 }));
    beacon.position.set(id === "board" ? 1.63 : id === "scanner" || id === "buzzer" ? -3.87 : 0, id === "board" ? 0.88 : id === "screen" ? 2.55 : id === "motor" ? 0.68 : id === "buzzer" ? -1.66 : id === "led" ? -1.73 : id === "power" ? -1.62 : 0.8, 0.38);
    group.add(beacon);
  }
  root.traverse(object => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return { root, units };
}

export function IoTGate3D({ parts, statuses, scanSignal, gateId, keyLoaded, onSelectPart }: {
  parts: Part[];
  statuses: Record<Part["id"], PartStatus>;
  scanSignal: "accepted" | "rejected" | null;
  gateId: string;
  keyLoaded: boolean;
  onSelectPart: (id: Part["id"]) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera; frame: number; root: THREE.Group } | null>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const pointer = useRef({ down: false, x: 0, y: 0, mode: "rotate" as "rotate" | "pan", active: new Map<number, { x: number; y: number }>(), pinchDistance: 0 });
  const dragModeRef = useRef<"rotate" | "pan">("rotate");
  const [dragMode, setDragMode] = useState<"rotate" | "pan">("rotate");
  const current = useRef({ parts, statuses, scanSignal, gateId, keyLoaded });
  current.current = { parts, statuses, scanSignal, gateId, keyLoaded };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      setWebglUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.setAttribute("aria-label", "Mô hình 3D cổng kiểm soát IoT SmartQR, kéo để xoay");
    renderer.domElement.setAttribute("role", "img");
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = null;
    const camera = new THREE.OrthographicCamera(-5.4, 5.4, 3.55, -3.55, 0.1, 80);
    camera.position.set(9, 7.5, 11);
    camera.lookAt(0, 0, 0);
    const starPositions = new Float32Array(180 * 3);
    let randomSeed = 20261029;
    for (let index = 0; index < starPositions.length; index += 3) {
      randomSeed = (randomSeed * 16807) % 2147483647;
      starPositions[index] = ((randomSeed / 2147483647) * 2 - 1) * 20;
      randomSeed = (randomSeed * 16807) % 2147483647;
      starPositions[index + 1] = ((randomSeed / 2147483647) * 2 - 1) * 13;
      starPositions[index + 2] = -38;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: 0xcbd5e1, size: 0.055, transparent: true, opacity: 0.72, sizeAttenuation: true }));
    stars.position.copy(camera.position);
    stars.quaternion.copy(camera.quaternion);
    scene.add(stars);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x64748b, 2.8));
    const keyLight = new THREE.DirectionalLight(0xffffff, 4.2);
    keyLight.position.set(-5, 9, 7);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -8;
    keyLight.shadow.camera.right = 8;
    keyLight.shadow.camera.top = 8;
    keyLight.shadow.camera.bottom = -8;
    scene.add(keyLight);
    const fill = new THREE.DirectionalLight(0xdceaff, 2.2);
    fill.position.set(6, 3, -7);
    scene.add(fill);
    const build = makeGateModel(statuses, scanSignal, gateId, keyLoaded);
    scene.add(build.root);
    const draw = () => {
      const active = sceneRef.current;
      if (!active || active.frame) return;
      active.frame = requestAnimationFrame(() => {
        if (sceneRef.current) sceneRef.current.frame = 0;
        renderer.render(scene, camera);
      });
    };
    const resize = () => {
      const width = Math.max(host.clientWidth, 1);
      const height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      const aspect = width / height;
      const viewHeight = aspect < 0.9 ? 7.3 : 6.9;
      camera.left = -viewHeight * aspect / 2;
      camera.right = viewHeight * aspect / 2;
      camera.top = viewHeight / 2;
      camera.bottom = -viewHeight / 2;
      camera.updateProjectionMatrix();
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    build.root.userData.gateModel = true;
    sceneRef.current = { renderer, scene, camera, frame: 0, root: build.root };
    drawRef.current = draw;
    resize();

    const pointerDown = (event: PointerEvent) => {
      event.preventDefault();
      pointer.current.active.set(event.pointerId, { x: event.clientX, y: event.clientY });
      pointer.current.down = true;
      pointer.current.x = event.clientX;
      pointer.current.y = event.clientY;
      pointer.current.mode = event.button === 2 || event.shiftKey || dragModeRef.current === "pan" ? "pan" : "rotate";
      if (pointer.current.active.size === 2) {
        const [first, second] = [...pointer.current.active.values()];
        pointer.current.pinchDistance = Math.hypot(first.x - second.x, first.y - second.y);
      }
      renderer.domElement.setPointerCapture?.(event.pointerId);
    };
    const pointerMove = (event: PointerEvent) => {
      if (!pointer.current.down) return;
      if (pointer.current.active.has(event.pointerId)) pointer.current.active.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointer.current.active.size >= 2) {
        const [first, second] = [...pointer.current.active.values()];
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        if (pointer.current.pinchDistance > 0 && distance > 0) {
          camera.zoom = THREE.MathUtils.clamp(camera.zoom * distance / pointer.current.pinchDistance, 0.7, 2.8);
          camera.updateProjectionMatrix();
          draw();
        }
        pointer.current.pinchDistance = distance;
        return;
      }
      const activeRoot = sceneRef.current?.root;
      if (!activeRoot) return;
      const deltaX = event.clientX - pointer.current.x;
      const deltaY = event.clientY - pointer.current.y;
      if (pointer.current.mode === "pan") {
        const canvasHeight = Math.max(renderer.domElement.clientHeight, 1);
        const worldPerPixel = (camera.top - camera.bottom) / camera.zoom / canvasHeight;
        camera.updateMatrixWorld();
        const cameraRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        const cameraUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
        activeRoot.position.addScaledVector(cameraRight, deltaX * worldPerPixel);
        activeRoot.position.addScaledVector(cameraUp, -deltaY * worldPerPixel);
      } else {
        activeRoot.rotation.y += deltaX * 0.008;
        activeRoot.rotation.x = THREE.MathUtils.clamp(activeRoot.rotation.x + deltaY * 0.01, -1.42, 1.42);
      }
      pointer.current.x = event.clientX;
      pointer.current.y = event.clientY;
      draw();
    };
    const pointerUp = (event: PointerEvent) => {
      pointer.current.active.delete(event.pointerId);
      pointer.current.down = pointer.current.active.size > 0;
      pointer.current.pinchDistance = 0;
      const remaining = [...pointer.current.active.values()][0];
      if (remaining) { pointer.current.x = remaining.x; pointer.current.y = remaining.y; }
    };
    const contextMenu = (event: MouseEvent) => event.preventDefault();
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * Math.exp(-event.deltaY * 0.001), 0.7, 2.8);
      camera.updateProjectionMatrix();
      draw();
    };
    renderer.domElement.addEventListener("pointerdown", pointerDown);
    renderer.domElement.addEventListener("pointermove", pointerMove);
    renderer.domElement.addEventListener("pointerup", pointerUp);
    renderer.domElement.addEventListener("pointercancel", pointerUp);
    renderer.domElement.addEventListener("contextmenu", contextMenu);
    renderer.domElement.addEventListener("wheel", wheel, { passive: false });

    return () => {
      observer.disconnect();
      if (sceneRef.current?.frame) cancelAnimationFrame(sceneRef.current.frame);
      renderer.domElement.removeEventListener("pointerdown", pointerDown);
      renderer.domElement.removeEventListener("pointermove", pointerMove);
      renderer.domElement.removeEventListener("pointerup", pointerUp);
      renderer.domElement.removeEventListener("pointercancel", pointerUp);
      renderer.domElement.removeEventListener("contextmenu", contextMenu);
      renderer.domElement.removeEventListener("wheel", wheel);
      const disposeTree = (root: THREE.Object3D) => root.traverse(object => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach(material => {
            if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial) material.map?.dispose();
            material.dispose();
          });
        }
      });
      disposeTree(build.root);
      starGeometry.dispose();
      stars.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
      drawRef.current = () => undefined;
    };
  }, []);

  useEffect(() => {
    const model = sceneRef.current;
    if (!model) return;
    const build = makeGateModel(statuses, scanSignal, gateId, keyLoaded);
    build.root.rotation.copy(model.root.rotation);
    build.root.position.copy(model.root.position);
    model.scene.remove(model.root);
    model.root.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => {
          if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial) material.map?.dispose();
          material.dispose();
        });
      }
    });
    build.root.userData.gateModel = true;
    model.root = build.root;
    model.scene.add(model.root);
    drawRef.current();
  }, [parts, statuses, scanSignal, gateId, keyLoaded]);

  const zoom = (factor: number) => {
    const camera = sceneRef.current?.camera;
    if (!camera) return;
    camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, 0.7, 2.8);
    camera.updateProjectionMatrix();
    drawRef.current();
  };
  const resetView = () => {
    const model = sceneRef.current;
    if (!model) return;
    model.camera.zoom = 1;
    model.camera.updateProjectionMatrix();
    model.root.rotation.set(0, 0, 0);
    model.root.position.set(0, 0, 0);
    drawRef.current();
  };
  const toggleDragMode = () => {
    const next = dragMode === "rotate" ? "pan" : "rotate";
    dragModeRef.current = next;
    setDragMode(next);
  };

  return <div className="iot-3d-stage" ref={hostRef} data-webgl-unavailable={webglUnavailable || undefined}>
    {webglUnavailable ? <div className="iot-3d-fallback"><b>Trình duyệt chưa bật WebGL</b><span>Dùng sơ đồ SVG bên dưới để xem linh kiện.</span></div> : null}
    <div className="iot-3d-hint">{dragMode === "rotate" ? "KÉO XOAY · SHIFT/CHUỘT PHẢI ĐỂ DI CHUYỂN" : "KÉO ĐỂ DI CHUYỂN · LĂN/CHỤM ĐỂ ZOOM"}</div>
    <div className="iot-3d-controls" aria-label="Điều khiển góc nhìn mô hình">
      <button type="button" onClick={toggleDragMode} aria-label={dragMode === "rotate" ? "Bật chế độ di chuyển mô hình" : "Bật chế độ xoay mô hình"} title={dragMode === "rotate" ? "Di chuyển mô hình" : "Xoay mô hình"} aria-pressed={dragMode === "pan"} className={dragMode === "pan" ? "active" : ""}><Move size={14}/></button>
      <button type="button" onClick={() => zoom(1.2)} aria-label="Phóng to" title="Phóng to"><Plus size={15}/></button>
      <button type="button" onClick={() => zoom(1 / 1.2)} aria-label="Thu nhỏ" title="Thu nhỏ"><Minus size={15}/></button>
      <button type="button" onClick={resetView} aria-label="Đặt lại góc nhìn" title="Đặt lại góc nhìn"><RotateCcw size={14}/></button>
    </div>
    <div className="iot-3d-hotspots" aria-label="Chọn linh kiện để xem trạng thái">
      {parts.map(item => <button key={item.id} type="button" onClick={() => onSelectPart(item.id)} title={`${item.label}: ${item.model}`} aria-label={`${item.label}, ${item.model}`}>
        <i style={{ background: `#${STATUS_COLOR[statuses[item.id]].toString(16).padStart(6, "0")}` }} />{item.label}
      </button>)}
    </div>
  </div>;
}
