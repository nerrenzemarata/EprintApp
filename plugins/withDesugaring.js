const { withAppBuildGradle } = require('@expo/config-plugins');

module.exports = function withDesugaring(config) {
  return withAppBuildGradle(config, (config) => {
    let gradle = config.modResults.contents;

    // Insert coreLibraryDesugaringEnabled after targetCompatibility line
    if (!gradle.includes('coreLibraryDesugaringEnabled')) {
      gradle = gradle.replace(
        /(targetCompatibility\s+JavaVersion\.[A-Z0-9_]+)/,
        '$1\n        coreLibraryDesugaringEnabled true'
      );
    }

    // Add desugar_jdk_libs dependency
    if (!gradle.includes('desugar_jdk_libs')) {
      gradle = gradle.replace(
        /dependencies\s*\{/,
        "dependencies {\n    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:2.1.4'"
      );
    }

    config.modResults.contents = gradle;
    return config;
  });
};
