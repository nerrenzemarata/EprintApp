const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Config plugin to pin the Gradle wrapper to 8.10.2.
 *
 * Gradle 9.x broke the SoftwareComponent publishing API used by expo-modules-core.
 * Gradle 8.10.2 is compatible with AGP 8.x and React Native 0.85.x.
 */
module.exports = function withGradleWrapper(config) {
  return withDangerousMod(config, [
    'android',
    async (config) => {
      const gradleWrapperPath = path.join(
        config.modRequest.platformProjectRoot,
        'gradle',
        'wrapper',
        'gradle-wrapper.properties'
      );

      if (fs.existsSync(gradleWrapperPath)) {
        let content = fs.readFileSync(gradleWrapperPath, 'utf8');
        content = content.replace(
          /distributionUrl=.+/,
          'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.13-all.zip'
        );
        fs.writeFileSync(gradleWrapperPath, content);
        console.log('[withGradleWrapper] Pinned Gradle to 8.13');
      } else {
        console.warn('[withGradleWrapper] gradle-wrapper.properties not found, skipping.');
      }

      return config;
    },
  ]);
};
