// WebGL ignores the line width of GL_LINES on most platforms, so lines are always 1 drawing buffer
// pixel wide. Wide lines are therefore rendered as one screen-space quad per line segment. The quad
// is drawn as an instance of four vertices whose `corner` attribute selects the segment end
// (x: 0 = start, 1 = end) and the side of the line (y: -1 or 1).
// Expects the `projectionMatrix` uniform to be declared.
export const wideLineVertexFunctions = `
// Moves end towards start so that it lies in front of the near plane (only relevant for
// perspective cameras). Adapted from three.js' LineMaterial.
void trimSegmentToNearPlane(const in vec4 start, inout vec4 end) {
  float a = projectionMatrix[2][2];
  float b = projectionMatrix[3][2];
  float nearEstimate = -0.5 * b / a;
  float alpha = (nearEstimate - start.z) / (end.z - start.z);
  end.xyz = mix(start.xyz, end.xyz, alpha);
}

// Returns the clip space position of a quad vertex for the line segment from viewStart to
// viewEnd (both in view space). The quad is widthInPixels wide and extends half of that
// beyond both segment ends (square caps), so that the segments of a polyline join without gaps.
// resolution is the size of the current viewport in drawing buffer pixels.
vec4 getWideLineClipPosition(
  vec4 viewStart,
  vec4 viewEnd,
  vec2 corner,
  float widthInPixels,
  vec2 resolution
) {
  bool isPerspective = projectionMatrix[2][3] == -1.0;
  if (isPerspective) {
    if (viewStart.z < 0.0 && viewEnd.z >= 0.0) {
      trimSegmentToNearPlane(viewStart, viewEnd);
    } else if (viewEnd.z < 0.0 && viewStart.z >= 0.0) {
      trimSegmentToNearPlane(viewEnd, viewStart);
    }
  }

  vec4 clipStart = projectionMatrix * viewStart;
  vec4 clipEnd = projectionMatrix * viewEnd;

  // The direction is computed in pixels so that the width does not depend on the aspect ratio.
  vec2 direction = (clipEnd.xy / clipEnd.w - clipStart.xy / clipStart.w) * resolution;
  float directionLength = length(direction);
  // Segments that are orthogonal to the screen are drawn as squares.
  direction = directionLength > 1e-6 ? direction / directionLength : vec2(1.0, 0.0);
  vec2 normal = vec2(-direction.y, direction.x);

  vec2 offsetInPixels =
    0.5 * widthInPixels * (corner.y * normal + (corner.x * 2.0 - 1.0) * direction);

  vec4 clipPosition = corner.x < 0.5 ? clipStart : clipEnd;
  // One pixel corresponds to 2 / resolution in normalized device coordinates.
  clipPosition.xy += offsetInPixels * 2.0 / resolution * clipPosition.w;
  return clipPosition;
}

// For lines that lie on a plane (e.g., crosshairs on a data plane), replaces the depth of a quad
// vertex with the depth of the plane at that screen position. Otherwise, the quad would keep the
// depth of the center line, so that the plane would hide the half of the quad on the side where
// the plane is closer to the camera, if the plane is tilted relative to the camera.
// viewPointOnPlane and viewPlaneNormal describe the plane in view space.
vec4 projectWideLineVertexOntoPlane(
  vec4 clipPosition,
  vec3 viewPointOnPlane,
  vec3 viewPlaneNormal
) {
  vec2 ndc = clipPosition.xy / clipPosition.w;
  bool isPerspective = projectionMatrix[2][3] == -1.0;
  // The view ray through the screen position of the vertex.
  vec3 rayOrigin;
  vec3 rayDirection;
  if (isPerspective) {
    rayOrigin = vec3(0.0);
    rayDirection = vec3(
      (ndc.x + projectionMatrix[2][0]) / projectionMatrix[0][0],
      (ndc.y + projectionMatrix[2][1]) / projectionMatrix[1][1],
      -1.0
    );
  } else {
    rayOrigin = vec3(
      (ndc.x - projectionMatrix[3][0]) / projectionMatrix[0][0],
      (ndc.y - projectionMatrix[3][1]) / projectionMatrix[1][1],
      0.0
    );
    rayDirection = vec3(0.0, 0.0, -1.0);
  }
  float denominator = dot(viewPlaneNormal, rayDirection);
  // Planes that are (almost) parallel to the view direction are hardly visible anyway.
  if (abs(denominator) < 1e-4) {
    return clipPosition;
  }
  float t = dot(viewPlaneNormal, viewPointOnPlane - rayOrigin) / denominator;
  vec4 clipPointOnPlane = projectionMatrix * vec4(rayOrigin + t * rayDirection, 1.0);
  // The quad then lies on the plane. To win the depth test against the plane despite rounding
  // errors, the material needs a polygon offset (see WideLine).
  clipPosition.z = clipPointOnPlane.z / clipPointOnPlane.w * clipPosition.w;
  return clipPosition;
}
`;
