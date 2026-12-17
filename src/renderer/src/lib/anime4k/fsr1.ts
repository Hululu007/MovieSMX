/**
 * FidelityFX Super Resolution 1 (FSR 1) 的 WebGL2 版本。
 *
 * 算法来源：AMD GPUOpen FidelityFX-FSR（MIT 协议，见同目录 glsl/LICENSE-FSR1.txt）：
 *   - EASU（Edge Adaptive Spatial Upscaling）：12 抽样边缘自适应放大
 *   - RCAS（Robust Contrast Adaptive Sharpening）：5 点自适应锐化
 *
 * 和原版 C/HLSL 的差异说明：
 *   1. 原版用 textureGather 一次取 2×2 四个像素，这里改成逐个 texel 采样（12 次取样），
 *      坐标换算更直观，也避免不同显卡对 textureGather 坐标偏移的细微差异；
 *   2. 原版用位运算近似倒数和反平方根（APrxLoRcpF1 / APrxLoRsqF1），这里用硬件
 *      rsqrt / 除法，并加极小的下限防止除零产生 NaN，画质只会更稳；
 *   3. 视频纹理上传时没有翻转 Y，所以 EASU 的采样坐标按「画面左上角为原点」计算，
 *      再把结果按 WebGL 的帧缓冲坐标写回，后续 RCAS 和最终 blit 都走标准坐标。
 */

/** EASU：输入原视频帧（RGBA8），输出目标分辨率的放大纹理（RGBA16F） */
export const FSR1_EASU_FRAG = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_inSize;   // 源视频实际像素尺寸
uniform vec2 u_outSize;  // 本次 EASU 的目标像素尺寸（按窗口/源尺寸决定）

out vec4 o_color;

// 取源图某个像素的颜色。p 用「像素中心坐标」：左上角第一个像素的中心是 (0, 0)。
// 视频纹理上传时第一行对应纹理 v=0（画面顶部），因此 y 直接向下增长即可。
vec3 fetchTap(vec2 p) {
  vec2 uv = (p + 0.5) / u_inSize;
  return texture(u_tex, clamp(uv, 0.0, 1.0)).rgb;
}

// EASU 的「负瓣」权重函数：近似 Lanczos2，不需要 sin / sqrt。
float tapWeight(float d2, float lob, float clp) {
  d2 = min(d2, clp);
  float wB = 0.4 * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = (25.0 / 16.0) * wB - (25.0 / 16.0 - 1.0);
  return wB * wA;
}

// 把一次 12-tap 中的某个抽样按旋转后的各向异性距离累加进去。
void accumTap(
  inout vec3 accum,
  inout float weight,
  vec2 off,
  vec2 dir,
  vec2 len,
  float lob,
  float clp,
  vec3 color
) {
  // 把偏移旋转到边缘方向坐标系，再按各向异性长度拉伸
  vec2 v = vec2(off.x * dir.x + off.y * dir.y, off.x * (-dir.y) + off.y * dir.x) * len;
  float w = tapWeight(dot(v, v), lob, clp);
  accum += color * w;
  weight += w;
}

// 累加一个双线性邻域的边缘方向/长度（对应原版 FsrEasuSetF）。
// lA/lB/lC/lD/lE 是以 c 为中心的十字形亮度：a 上、b 左、c 中、d 右、e 下。
void accumDir(
  inout vec2 dir,
  inout float len,
  vec2 pp,
  bool biS, bool biT, bool biU, bool biV,
  float lA, float lB, float lC, float lD, float lE
) {
  float w = 0.0;
  if (biS) w = (1.0 - pp.x) * (1.0 - pp.y);
  if (biT) w = pp.x * (1.0 - pp.y);
  if (biU) w = (1.0 - pp.x) * pp.y;
  if (biV) w = pp.x * pp.y;

  // 水平方向：比较中心两侧的亮度差，方向朝梯度大的一侧；长度按梯度反转程度衰减
  float dc = lD - lC;
  float cb = lC - lB;
  float lenX = 1.0 / max(abs(dc), abs(cb));
  lenX = max(abs(dc), abs(cb)) < 1e-6 ? 1e6 : lenX;
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX *= lenX;
  len += lenX * w;

  // 垂直方向同理
  float ec = lE - lC;
  float ca = lC - lA;
  float lenY = 1.0 / max(abs(ec), abs(ca));
  lenY = max(abs(ec), abs(ca)) < 1e-6 ? 1e6 : lenY;
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY *= lenY;
  len += lenY * w;
}

void main() {
  // 输出像素在画面中的整数坐标（以左上角为原点），与源帧方向一致
  vec2 ip = vec2(floor(gl_FragCoord.x), u_outSize.y - 1.0 - floor(gl_FragCoord.y));

  // 输出像素中心映射到输入像素中心坐标（和 FsrEasuCon 的 con0 等价）
  vec2 pp = (ip + 0.5) * (u_inSize / u_outSize) - 0.5;
  vec2 fp = floor(pp);
  vec2 frac = pp - fp;

  // 12 个抽样点（原版 4 次 textureGather 拆成逐个取样）
  vec3 b = fetchTap(fp + vec2( 0.0, -1.0));
  vec3 c = fetchTap(fp + vec2( 1.0, -1.0));
  vec3 e = fetchTap(fp + vec2(-1.0,  0.0));
  vec3 f = fetchTap(fp + vec2( 0.0,  0.0));
  vec3 g = fetchTap(fp + vec2( 1.0,  0.0));
  vec3 h = fetchTap(fp + vec2( 2.0,  0.0));
  vec3 i = fetchTap(fp + vec2(-1.0,  1.0));
  vec3 j = fetchTap(fp + vec2( 0.0,  1.0));
  vec3 k = fetchTap(fp + vec2( 1.0,  1.0));
  vec3 l = fetchTap(fp + vec2( 2.0,  1.0));
  vec3 n = fetchTap(fp + vec2( 0.0,  2.0));
  vec3 o = fetchTap(fp + vec2( 1.0,  2.0));

  // 亮度近似 = 0.5R + G + 0.5B，够用且便宜
  float bL = 0.5 * b.r + b.g + 0.5 * b.b;
  float cL = 0.5 * c.r + c.g + 0.5 * c.b;
  float eL = 0.5 * e.r + e.g + 0.5 * e.b;
  float fL = 0.5 * f.r + f.g + 0.5 * f.b;
  float gL = 0.5 * g.r + g.g + 0.5 * g.b;
  float hL = 0.5 * h.r + h.g + 0.5 * h.b;
  float iL = 0.5 * i.r + i.g + 0.5 * i.b;
  float jL = 0.5 * j.r + j.g + 0.5 * j.b;
  float kL = 0.5 * k.r + k.g + 0.5 * k.b;
  float lL = 0.5 * l.r + l.g + 0.5 * l.b;
  float nL = 0.5 * n.r + n.g + 0.5 * n.b;
  float oL = 0.5 * o.r + o.g + 0.5 * o.b;

  // 按四个象限的双线性权重累加边缘方向与长度
  vec2 dir = vec2(0.0);
  float len = 0.0;
  accumDir(dir, len, frac, true,  false, false, false, bL, eL, fL, gL, jL);
  accumDir(dir, len, frac, false, true,  false, false, cL, fL, gL, hL, kL);
  accumDir(dir, len, frac, false, false, true,  false, fL, iL, jL, kL, nL);
  accumDir(dir, len, frac, false, false, false, true,  gL, jL, kL, lL, oL);

  // 归一化方向；方向几乎为 0 时当作水平方向，避免 0/0
  float dirR2 = dot(dir, dir);
  bool zeroDir = dirR2 < (1.0 / 32768.0);
  dir = zeroDir ? vec2(1.0, 0.0) : dir * inversesqrt(max(dirR2, 1e-12));

  // 把长度从 0..2 压到 0..1 并平方，边缘越强越接近 1
  len = len * 0.5;
  len *= len;

  // 窗口形状：普通 1:1，斜边时稍微拉长到 sqrt(2)
  float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);

  // 负瓣强度与距离裁剪点
  float lob = 0.5 + ((0.25 - 0.04) - 0.5) * len;
  float clp = 1.0 / max(lob, 1e-5);

  // 用最近的 4 个像素限制结果，避免边缘过冲出现光晕
  vec3 min4 = min(min(f, g), min(j, k));
  vec3 max4 = max(max(f, g), max(j, k));

  // 12 个抽样按权重累加
  vec3 accum = vec3(0.0);
  float weight = 0.0;
  accumTap(accum, weight, vec2( 0.0, -1.0) - frac, dir, len2, lob, clp, b);
  accumTap(accum, weight, vec2( 1.0, -1.0) - frac, dir, len2, lob, clp, c);
  accumTap(accum, weight, vec2(-1.0,  1.0) - frac, dir, len2, lob, clp, i);
  accumTap(accum, weight, vec2( 0.0,  1.0) - frac, dir, len2, lob, clp, j);
  accumTap(accum, weight, vec2( 0.0,  0.0) - frac, dir, len2, lob, clp, f);
  accumTap(accum, weight, vec2(-1.0,  0.0) - frac, dir, len2, lob, clp, e);
  accumTap(accum, weight, vec2( 1.0,  1.0) - frac, dir, len2, lob, clp, k);
  accumTap(accum, weight, vec2( 2.0,  1.0) - frac, dir, len2, lob, clp, l);
  accumTap(accum, weight, vec2( 2.0,  0.0) - frac, dir, len2, lob, clp, h);
  accumTap(accum, weight, vec2( 1.0,  0.0) - frac, dir, len2, lob, clp, g);
  accumTap(accum, weight, vec2( 1.0,  2.0) - frac, dir, len2, lob, clp, o);
  accumTap(accum, weight, vec2( 0.0,  2.0) - frac, dir, len2, lob, clp, n);

  vec3 color = clamp(accum / max(weight, 1e-6), min4, max4);
  o_color = vec4(color, 1.0);
}
`

/** RCAS：输入 EASU 放大后的纹理（RGBA16F），做对比度自适应锐化，输出到纹理或画面 */
export const FSR1_RCAS_FRAG = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_outSize; // RCAS 输入/输出纹理尺寸（两者一致）

out vec4 o_color;

// 取指定整数像素，越界夹到边缘（等价于 CLAMP_TO_EDGE）
vec3 loadTap(ivec2 p, ivec2 maxP) {
  return texelFetch(u_tex, clamp(p, ivec2(0), maxP), 0).rgb;
}

float luma(vec3 c) {
  return 0.5 * c.r + c.g + 0.5 * c.b;
}

void main() {
  ivec2 ip = ivec2(floor(gl_FragCoord.xy));
  ivec2 maxP = ivec2(int(u_outSize.x) - 1, int(u_outSize.y) - 1);

  // 最小 3×3 邻域：上 b、左 d、中 e、右 f、下 h
  vec3 b = loadTap(ip + ivec2( 0, -1), maxP);
  vec3 d = loadTap(ip + ivec2(-1,  0), maxP);
  vec3 e = loadTap(ip, maxP);
  vec3 f = loadTap(ip + ivec2( 1,  0), maxP);
  vec3 h = loadTap(ip + ivec2( 0,  1), maxP);

  float bL = luma(b);
  float dL = luma(d);
  float eL = luma(e);
  float fL = luma(f);
  float hL = luma(h);

  // 噪声检测：中心与四邻的平均差越小、局部对比越低，说明越像噪点，锐化就收着点
  float nz = 0.25 * (bL + dL + fL + hL) - eL;
  float hi = max(max(bL, dL), max(eL, max(fL, hL)));
  float lo = min(min(bL, dL), min(eL, min(fL, hL)));
  float range = max(hi - lo, 1e-5);
  nz = clamp(abs(nz) / range, 0.0, 1.0);
  nz = 1.0 - 0.5 * nz;

  // 四邻的最小/最大，用来限制锐化后的过冲
  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));

  // 限制每个通道的锐化强度（原版 FSR_RCAS_LIMIT = 0.25 - 1/16 = 0.1875）
  const float LIMIT = 0.1875;

  vec3 hitMin = min(mn4, e) / max(4.0 * mx4, 1e-5);

  // hitMax 原式是 (1 - max(mx4, e)) / (4 * mn4 - 4)。
  // mn4 接近 1 时除数为 0，分子也接近 0，这里直接按 0 处理，避免 0/0。
  vec3 denomMax = 4.0 * mn4 - 4.0;
  vec3 hitMax = vec3(
    abs(denomMax.r) < 1e-4 ? 0.0 : (1.0 - max(mx4.r, e.r)) / denomMax.r,
    abs(denomMax.g) < 1e-4 ? 0.0 : (1.0 - max(mx4.g, e.g)) / denomMax.g,
    abs(denomMax.b) < 1e-4 ? 0.0 : (1.0 - max(mx4.b, e.b)) / denomMax.b
  );

  vec3 lobe3 = max(-hitMin, hitMax);
  float lobe = max(max(lobe3.r, lobe3.g), lobe3.b);
  lobe = clamp(lobe, -LIMIT, 0.0) * 0.87; // 0.87 = exp2(-0.2)，等效 FSR 的 sharpness=0.2，锐度适中不过冲
  lobe *= nz; // 去噪：平坦/噪点区域自动减少锐化

  float rcpL = 1.0 / (4.0 * lobe + 1.0);
  vec3 color = (e + lobe * (b + d + f + h)) * rcpL;
  o_color = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`