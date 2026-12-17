const assert = require('node:assert/strict');
const { VersionActions } = require('nx/release');

// The semantic crate has an explicit package version and no workspace dependencies.
module.exports = class GovernanceCargoVersionActions extends VersionActions {
  validManifestFilenames = ['Cargo.toml'];
  excludeManifestsFromFormatting = true;

  readCurrentVersionFromSourceManifest(tree) {
    const [{ manifestPath }] = this.manifestsToUpdate;
    const manifest = tree.read(manifestPath, 'utf8');
    const section = manifest.match(/^\[package\]\n([^[]*)/m)?.[1];
    const currentVersion = section?.match(/^version = "([^"]+)"$/m)?.[1];
    assert.ok(currentVersion, 'Expected an explicit Cargo package version');
    return { currentVersion, manifestPath };
  }

  updateProjectVersion(tree, version) {
    const { manifestPath, currentVersion } =
      this.readCurrentVersionFromSourceManifest(tree);
    // This route only previews the already prepared first Cargo version.
    assert.equal(version, currentVersion);
    return [
      'Verified prepared Cargo version ' + version + ' in ' + manifestPath,
    ];
  }

  readCurrentVersionOfDependency() {
    return { currentVersion: null, dependencyCollection: null };
  }

  updateProjectDependencies() {
    return [];
  }
};
