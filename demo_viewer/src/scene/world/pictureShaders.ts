// The last steps of a picture: from the pixels that the world was drawn with to those of
// the window.

import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

/** Take each pixel as it is. */
export const COPY = /* glsl */`
uniform sampler2D picture;
void main() { gl_FragColor = vec4( texelFetch( picture, ivec2( gl_FragCoord.xy ), 0 ).rgb, 1.0 ); }
`;

/** Another size without any care for edges. A smaller window takes the mean of four places. */
export const STRETCH = /* glsl */`
uniform sampler2D picture;
uniform vec2 size;
void main() {
  vec2 pixel = 1.0 / size, at = gl_FragCoord.xy * pixel;
  vec2 aside = max( vec2( textureSize( picture, 0 ) ) * pixel - 1.0, 0.0 ) * 0.5 / vec2( textureSize( picture, 0 ) );
  gl_FragColor = vec4( 0.25 * (
    texture2D( picture, at + aside ).rgb + texture2D( picture, at - aside ).rgb +
    texture2D( picture, at + vec2( aside.x, -aside.y ) ).rgb + texture2D( picture, at + vec2( -aside.x, aside.y ) ).rgb ), 1.0 );
}
`;

// The next two follow the two passes of FidelityFX Super Resolution 1.0.
// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
// Permission is hereby granted, free of charge, to any person obtaining a copy of this
// software and associated documentation files (the "Software"), to deal in the Software
// without restriction, including without limitation the rights to use, copy, modify, merge,
// publish, distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY
// OF ANY KIND, EXPRESS OR IMPLIED.

/** A larger picture. The filter lies along the edges, so they stay sharp and smooth. */
export const ENLARGE = /* glsl */`
uniform sampler2D picture;
uniform vec2 size;
float light( const in vec3 color ) { return dot( color, vec3( 0.5, 1.0, 0.5 ) ); }
void edge( inout vec2 way, inout float sharp, const in float share, const in float up, const in float left, const in float here, const in float right, const in float down ) {
  vec2 change = vec2( right - left, down - up );
  vec2 most = max( max( abs( vec2( right, down ) - here ), abs( here - vec2( left, up ) ) ), 1e-5 );
  vec2 straight = clamp( abs( change ) / most, 0.0, 1.0 );
  way += change * share;
  sharp += dot( straight * straight, vec2( share ) );
}
void take( inout vec4 sum, const in vec2 away, const in vec2 way, const in vec2 stretch, const in float lobe, const in float end, const in vec3 color ) {
  vec2 at = vec2( dot( away, way ), dot( away, vec2( -way.y, way.x ) ) ) * stretch;
  float far = min( dot( at, at ), end );
  float base = 0.4 * far - 1.0, window = lobe * far - 1.0;
  float weight = ( 1.5625 * base * base - 0.5625 ) * window * window;
  sum += vec4( color * weight, weight );
}
void main() {
  ivec2 last = textureSize( picture, 0 ) - 1;
  vec2 place = gl_FragCoord.xy * vec2( last + 1 ) / size - 0.5;
  ivec2 first = ivec2( floor( place ) );
  vec2 part = place - floor( place );
  #define TEXEL( x, y ) texelFetch( picture, clamp( first + ivec2( x, y ), ivec2( 0 ), last ), 0 ).rgb
  vec3 b = TEXEL( 0, -1 ), c = TEXEL( 1, -1 ), e = TEXEL( -1, 0 ), f = TEXEL( 0, 0 ), g = TEXEL( 1, 0 ), h = TEXEL( 2, 0 );
  vec3 i = TEXEL( -1, 1 ), j = TEXEL( 0, 1 ), k = TEXEL( 1, 1 ), l = TEXEL( 2, 1 ), n = TEXEL( 0, 2 ), o = TEXEL( 1, 2 );
  float lf = light( f ), lg = light( g ), lj = light( j ), lk = light( k );
  vec2 way = vec2( 0.0 );
  float sharp = 0.0;
  edge( way, sharp, ( 1.0 - part.x ) * ( 1.0 - part.y ), light( b ), light( e ), lf, lg, lj );
  edge( way, sharp, part.x * ( 1.0 - part.y ), light( c ), lf, lg, light( h ), lk );
  edge( way, sharp, ( 1.0 - part.x ) * part.y, lf, light( i ), lj, lk, light( n ) );
  edge( way, sharp, part.x * part.y, lg, lj, lk, light( l ), light( o ) );
  float strength = dot( way, way );
  way = strength < 1.0 / 32768.0 ? vec2( 1.0, 0.0 ) : way * inversesqrt( strength );
  sharp = 0.25 * sharp * sharp;
  float longer = 1.0 / max( abs( way.x ), abs( way.y ) );
  vec2 stretch = vec2( 1.0 + ( longer - 1.0 ) * sharp, 1.0 - 0.5 * sharp );
  float lobe = 0.5 - 0.29 * sharp, end = 1.0 / lobe;
  vec4 sum = vec4( 0.0 );
  #define TAKE( x, y, color ) take( sum, vec2( x, y ) - part, way, stretch, lobe, end, color )
  TAKE( 0.0, -1.0, b ); TAKE( 1.0, -1.0, c ); TAKE( -1.0, 0.0, e ); TAKE( 0.0, 0.0, f ); TAKE( 1.0, 0.0, g ); TAKE( 2.0, 0.0, h );
  TAKE( -1.0, 1.0, i ); TAKE( 0.0, 1.0, j ); TAKE( 1.0, 1.0, k ); TAKE( 2.0, 1.0, l ); TAKE( 0.0, 2.0, n ); TAKE( 1.0, 2.0, o );
  // The filter must not invent light at an edge.
  gl_FragColor = vec4( clamp( sum.rgb / sum.a, min( min( f, g ), min( j, k ) ), max( max( f, g ), max( j, k ) ) ), 1.0 );
}
`;

/** Clearer details, as much as the pixels around allow without a halo. */
export const SHARPEN = /* glsl */`
uniform sampler2D picture;
uniform float amount;
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy ), last = textureSize( picture, 0 ) - 1;
  #define TEXEL( x, y ) texelFetch( picture, clamp( at + ivec2( x, y ), ivec2( 0 ), last ), 0 ).rgb
  vec3 up = TEXEL( 0, -1 ), left = TEXEL( -1, 0 ), here = TEXEL( 0, 0 ), right = TEXEL( 1, 0 ), down = TEXEL( 0, 1 );
  vec3 low = min( min( up, left ), min( right, down ) ), high = max( max( up, left ), max( right, down ) );
  vec3 dark = min( low, here ) / max( 4.0 * high, 1e-5 ), bright = ( 1.0 - max( high, here ) ) / min( 4.0 * low - 4.0, -1e-5 );
  vec3 most = max( -dark, bright );
  float lobe = max( -0.1875, min( max( most.r, max( most.g, most.b ) ), 0.0 ) ) * amount;
  gl_FragColor = vec4( ( lobe * ( up + left + right + down ) + here ) / ( 4.0 * lobe + 1.0 ), 1.0 );
}
`;

/** Smooth the steps of edges in the finished picture. */
export const { fragmentShader: SMOOTH } = FXAAShader;
