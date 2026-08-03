/**
 * Expo plugin: adds a network_security_config.xml that allows cleartext
 * WebSocket (ws://) traffic to the local 192.168.0.x subnet.
 *
 * Required because:
 * - ESP32 WebSocket server runs on ws://192.168.0.100:8765 (no TLS)
 * - Android 9+ blocks cleartext traffic by default
 * - Lenovo Tab K11 (Android 15) enforces this strictly
 */

const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs   = require('fs');
const path = require('path');

const NETWORK_SECURITY_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- Allow cleartext (ws://, http://) to local printer and ESP32 -->
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">192.168.0.100</domain>
    <domain includeSubdomains="false">192.168.0.103</domain>
  </domain-config>
</network-security-config>
`;

// Step 1: write the XML file into res/xml/
const withNetworkSecurityFile = (config) =>
  withDangerousMod(config, [
    'android',
    async (cfg) => {
      const resXmlDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app', 'src', 'main', 'res', 'xml'
      );
      fs.mkdirSync(resXmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(resXmlDir, 'network_security_config.xml'),
        NETWORK_SECURITY_XML
      );
      return cfg;
    },
  ]);

// Step 2: reference it in AndroidManifest.xml <application>
const withNetworkSecurityManifest = (config) =>
  withAndroidManifest(config, async (cfg) => {
    const app = cfg.modResults.manifest.application[0];
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return cfg;
  });

module.exports = (config) => {
  config = withNetworkSecurityFile(config);
  config = withNetworkSecurityManifest(config);
  return config;
};
