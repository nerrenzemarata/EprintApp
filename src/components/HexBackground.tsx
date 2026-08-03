import React from 'react';
import { StyleSheet } from 'react-native';
import { useWindowDimensions } from 'react-native';
import Svg, { Defs, Pattern, Polygon, Rect, Ellipse } from 'react-native-svg';

/**
 * Full-screen hex-grid background matching the EPrint prototype.
 * Place as the FIRST child inside SafeAreaView (position: absolute).
 */
export default function HexBackground() {
  const { width, height } = useWindowDimensions();

  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
    >
      <Defs>
        <Pattern
          id="hxPat"
          x="0" y="0"
          width="140" height="161.6"
          patternUnits="userSpaceOnUse"
        >
          <Polygon points="70,4 134,39.5 134,110.5 70,146 6,110.5 6,39.5"
            fill="none" stroke="#c5cde8" strokeWidth="1.5"/>
          <Polygon points="70,115 134,150.5 134,221.5 70,257 6,221.5 6,150.5"
            fill="none" stroke="#c5cde8" strokeWidth="1.5"/>
          <Polygon points="0,58 64,93.5 64,164.5 0,200 -64,164.5 -64,93.5"
            fill="none" stroke="#c5cde8" strokeWidth="1.5"/>
          <Polygon points="140,58 204,93.5 204,164.5 140,200 76,164.5 76,93.5"
            fill="none" stroke="#c5cde8" strokeWidth="1.5"/>
        </Pattern>
      </Defs>

      {/* Base fill */}
      <Rect width={width} height={height} fill="#e8eaf0"/>
      {/* Hex grid overlay */}
      <Rect width={width} height={height} fill="url(#hxPat)"/>
      {/* Subtle gold glow — top left */}
      <Ellipse
        cx={width * 0.16} cy={height * 0.38}
        rx={width * 0.22} ry={height * 0.25}
        fill="rgba(240,180,41,0.05)"
      />
      {/* Subtle navy glow — bottom right */}
      <Ellipse
        cx={width * 0.84} cy={height * 0.63}
        rx={width * 0.20} ry={height * 0.23}
        fill="rgba(26,42,108,0.04)"
      />
    </Svg>
  );
}
