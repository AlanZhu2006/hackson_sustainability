import { DataTexture, RedIntegerFormat, UnsignedIntType, Vector2 } from 'three';

/**
 * GaussianSplats3D 0.4.7's default RGBA32UI texture interleaves RGB+A and XYZ.
 * For rapidly changing colors, add a separate compact R32UI RGB plane to the
 * existing Gaussian material. Geometry, covariance, sorting and alpha blending
 * are untouched. The native center/color texture remains the source of alpha.
 * If the pinned shader contract is unavailable, the caller uses the native
 * interleaved texture path instead.
 */
export function createColorBuffer(viewer, count) {
  const mesh = viewer.getSplatMesh();
  const material = mesh.material;
  const uniformMarker = 'uniform highp usampler2D centersColorsTexture;';
  const colorMarker = 'vColor = uintToRGBAVec(sampledCenterColor.r);';
  if (!material?.vertexShader?.includes(uniformMarker)
      || !material.vertexShader.includes(colorMarker)) return null;
  const width = Math.min(4096, viewer.renderer.capabilities.maxTextureSize);
  const height = Math.ceil(count / width);
  if (height > viewer.renderer.capabilities.maxTextureSize) return null;
  const data = new Uint32Array(width * height);
  const texture = new DataTexture(data, width, height, RedIntegerFormat, UnsignedIntType);
  texture.internalFormat = 'R32UI';
  texture.needsUpdate = true;
  const enabled = {value: 0};
  material.uniforms.solarTwinColorTexture = {value: texture};
  material.uniforms.solarTwinColorTextureSize = {value: new Vector2(width, height)};
  material.uniforms.solarTwinColorEnabled = enabled;
  material.vertexShader = material.vertexShader
    .replace(uniformMarker, uniformMarker + `
        uniform highp usampler2D solarTwinColorTexture;
        uniform vec2 solarTwinColorTextureSize;
        uniform int solarTwinColorEnabled;
    `)
    .replace(colorMarker, colorMarker + `
        if (solarTwinColorEnabled == 1) {
            uint rowWidth = uint(solarTwinColorTextureSize.x);
            ivec2 colorCoord = ivec2(int(splatIndex % rowWidth), int(splatIndex / rowWidth));
            uint rgb = texelFetch(solarTwinColorTexture, colorCoord, 0).r;
            vColor.rgb = uintToRGBAVec(rgb).rgb;
        }
    `);
  material.needsUpdate = true;
  material.uniformsNeedUpdate = true;
  return {data, texture, width, height, enabled, count};
}

/** Reupload the existing color-only data plane, never centers/covariances. */
export function uploadColorBuffer(renderer, plane) {
  const props = renderer.properties.get(plane.texture);
  if (!props?.__webglTexture) {
    plane.texture.needsUpdate = true;
    return;
  }
  const gl = renderer.getContext();
  renderer.state.bindTexture(gl.TEXTURE_2D, props.__webglTexture);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, plane.width, plane.height,
    gl.RED_INTEGER, gl.UNSIGNED_INT, plane.data);
  renderer.state.unbindTexture();
}
