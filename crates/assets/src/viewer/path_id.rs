//! The number that a demo and a map use for a prefab.
//!
//! The pinned prefab snapshot does not list monuments and other parts of the
//! landscape, but an installed game has their paths.

pub(crate) use demo_parser_gamefiles::path_id;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::viewer::embedded_prefabs;

    #[test]
    fn every_prefab_of_the_snapshot_has_the_number_of_its_path() {
        let snapshot = embedded_prefabs().expect("snapshot");
        assert!(snapshot.prefabs.len() > 5000);
        for (id, prefab) in &snapshot.prefabs {
            assert_eq!(*id, path_id(&prefab.path.to_lowercase()).to_string());
        }
    }

    #[test]
    fn a_monument_outside_the_snapshot_has_its_number() {
        let path = "assets/bundled/prefabs/autospawn/monument/harbor/harbor_1.prefab";
        assert_eq!(path_id(path), 3_348_191_966);
    }
}
