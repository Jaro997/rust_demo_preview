use super::*;
use crate::terrain::test_helpers::{PATH_WIDTH, blob, path_message};

fn read(messages: &[Vec<u8>]) -> MapPaths {
    let mut paths = MapPaths::default();
    for message in messages {
        paths.read(message);
    }
    paths
}

fn line(count: u8) -> Vec<[f32; 3]> {
    (0..count)
        .map(|step| [f32::from(step) * 8.0, 0.0, -1.5])
        .collect()
}

#[test]
fn a_path_keeps_its_kind_width_tier_and_nodes() {
    let paths = read(&[
        path_message("Road 3", 1 << 11, 2, &line(5)),
        path_message("Rail 4", 0, 1, &line(2)),
        path_message("River 5", 0, 0, &line(3)),
        path_message("Powerline 6", 0, 0, &line(3)),
        path_message("custom", 1 << 14, 0, &line(3)),
    ]);
    let kinds: Vec<_> = paths.paths.iter().map(|path| path.kind).collect();
    assert_eq!(
        kinds,
        [
            PathKind::Road,
            PathKind::Rail,
            PathKind::River,
            PathKind::Powerline,
            PathKind::River
        ]
    );
    assert_eq!(paths.dropped, 0);
    let road = &paths.paths[0];
    assert_eq!((road.width, road.tier, road.closed), (PATH_WIDTH, 2, false));
    assert_eq!(road.nodes, line(5), "a missing axis is zero");
}

#[test]
fn only_a_line_with_meeting_ends_is_closed() {
    let ring = [
        [0.0, 0.0, 0.0],
        [8.0, 0.0, 0.0],
        [8.0, 0.0, 8.0],
        [0.0, 0.0, 8.0],
    ];
    let paths = read(&[
        path_message("Road 0", 0, 0, &ring),
        path_message("Road 1", 0, 0, &ring[..3]),
        path_message("Road 2", 0, 0, &line(4)),
    ]);
    let closed: Vec<_> = paths.paths.iter().map(|path| path.closed).collect();
    assert_eq!(closed, [true, false, false]);
}

#[test]
fn a_bad_path_is_left_out() {
    let good = path_message("Road 0", 0, 0, &line(3));
    let mut wide = good.clone();
    wide.extend([5 << 3 | 5]);
    wide.extend(1.0e9_f32.to_le_bytes());
    let mut endless = good.clone();
    endless.extend([5 << 3 | 5]);
    endless.extend(f32::NAN.to_le_bytes());
    let paths = read(&[
        path_message("Road 1", 0, 0, &line(1)),
        path_message("Road 2", 0, 0, &[[0.0; 3], [1.0e9, 0.0, 0.0]]),
        [good.clone(), blob(15, &[0x20, 1])].concat(),
        [good.clone(), vec![5 << 3, 1]].concat(),
        good[..good.len() - 2].to_vec(),
        wide,
        endless,
        good,
    ]);
    assert_eq!((paths.paths.len(), paths.dropped), (1, 7));
    let other = read(&[path_message("Tunnel 1", 0, 0, &line(3))]);
    assert_eq!(
        (other.paths.len(), other.dropped),
        (0, 0),
        "not a known kind"
    );
}

#[test]
fn paths_and_nodes_have_a_limit() {
    let short = path_message("Road 0", 0, 0, &line(2));
    let paths = read(&vec![short; MAX_GROUND_PATHS + 2]);
    assert_eq!((paths.paths.len(), paths.dropped), (MAX_GROUND_PATHS, 2));
    let long = path_message("Road 0", 0, 0, &vec![[1.0; 3]; MAX_GROUND_NODES / 2]);
    let paths = read(&[long.clone(), long, path_message("Road 0", 0, 0, &line(2))]);
    assert_eq!((paths.paths.len(), paths.dropped), (2, 1));
}
