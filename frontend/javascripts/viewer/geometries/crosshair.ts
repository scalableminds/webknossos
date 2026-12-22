import { DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry } from "three";

export default class Crosshair {
  readonly mesh = new Group();
  private readonly material = new MeshBasicMaterial({ color: "#1BFF76", side: DoubleSide });
  private readonly rings = [new RingGeometry(128, 132, 64), new RingGeometry(4, 8, 64)];

  constructor() {
    for (const ring of this.rings) {
      this.mesh.add(new Mesh(ring, this.material));
    }
    this.mesh.position.z = 0.5;
    this.mesh.scale.setScalar(0);
  }

  setScale(value: number) {
    if (value > 0.01 && value < 1) {
      this.mesh.scale.setScalar(value);
    }
  }

  destroy() {
    for (const ring of this.rings) ring.dispose();
    this.material.dispose();
  }
}
