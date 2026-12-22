import { Mesh, PlaneGeometry } from "three";
import { FLIGHT_PLANE_WIDTH, OrthoViews } from "viewer/constants";
import PlaneMaterialFactory from "viewer/geometries/materials/plane_material_factory";

// The shader samples a spherical cap and projects it onto this flat plane.
export default class FlightModePlane {
  readonly materialFactory = new PlaneMaterialFactory(OrthoViews.PLANE_XY, false, 4);
  readonly mesh = new Mesh(
    new PlaneGeometry(FLIGHT_PLANE_WIDTH, FLIGHT_PLANE_WIDTH),
    this.materialFactory.setup().getMaterial(),
  );

  constructor() {
    this.mesh.matrixAutoUpdate = false;
  }

  destroy() {
    this.materialFactory.destroy();
    this.mesh.geometry.dispose();
  }
}
