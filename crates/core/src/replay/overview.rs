//! What happened in a recording, in a few numbers.
//!
//! [`demo_overview`] reads a whole demo once and returns a small summary for a
//! list of demos: who recorded it, with whom, who died, and where the raids are.

use std::ops::ControlFlow;
use std::path::Path;

use rustc_hash::{FxHashMap, FxHashSet};
use serde::Serialize;

use super::driver::drive_demo;
use super::error::ReplayError;
use super::pack::{PackFile, is_pack};
use super::players::{PlayerCatalog, recorder_from_client};
use crate::contract::{
    ActivityKind, AffiliationComponent, ComponentMap, ContractError, EntityKey, Event, F32,
    FxEvent, PlayerCatalogEntry,
};
use crate::demo::Header;
use crate::state::{Sink, TransformPatch, World, derive_activity};

/// Width of one step of the timelines, in milliseconds.
const STEP_MS: u64 = 10_000;
/// Steps that count as one raid when the place of the raid is chosen.
const RAID_STEPS: usize = 18;

/// One person of a recording.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    /// Steam ID in decimal.
    pub steam_id: String,
    /// Last known name.
    pub name: Option<String>,
}

/// Explosives that went off, by the tool that players raid with.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Explosives {
    /// Rockets of every kind that hit something.
    pub rockets: u32,
    /// Timed explosive charges.
    pub c4: u32,
    /// Satchel charges.
    pub satchels: u32,
    /// Bean cans, 40 mm shells, artillery rockets, and siege weapons.
    pub other: u32,
}

/// The time and place with the most explosives.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RaidSpot {
    /// Start of the busiest time in milliseconds.
    pub start_ms: u64,
    /// East position in metres from the map centre.
    pub x: f32,
    /// North position in metres from the map centre.
    pub z: f32,
}

/// Everything that needs a full decode of the demo.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Events {
    /// Deaths of real players.
    pub deaths: u32,
    /// Deaths of the recorder.
    pub recorder_deaths: u32,
    /// Explosives that went off.
    pub explosives: Explosives,
    /// Width of one step of the two timelines in milliseconds.
    pub step_ms: u64,
    /// Explosives in each step.
    pub raid_timeline: Vec<u32>,
    /// Deaths of real players in each step.
    pub death_timeline: Vec<u32>,
    /// The busiest raid.
    pub raid: Option<RaidSpot>,
}

/// Summary of one recording.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoOverview {
    /// Length of the recording in milliseconds.
    pub duration_ms: Option<u64>,
    /// Start of the recording in seconds since the Unix epoch.
    pub recorded_at: Option<i64>,
    /// Map name, such as `Procedural Map`.
    pub level: Option<String>,
    /// Map size in metres.
    pub level_size: Option<u32>,
    /// Map seed.
    pub level_seed: Option<u32>,
    /// Player who recorded the demo.
    pub recorder: Option<Person>,
    /// Other players in the clan or team of the recorder, by name.
    pub mates: Vec<Person>,
    /// Real players that appear in the recording.
    pub players: usize,
    /// Chat messages.
    pub chat: u32,
    /// The rest, or none for a file that holds no recorded demo.
    pub events: Option<Events>,
}

/// Kind of an explosive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Explosive {
    Rocket,
    C4,
    Satchel,
    Other,
}

/// Explosive of an effect name, or none for every other effect.
///
/// Helicopters, Bradleys, and SAM sites have explosions with similar names in
/// other folders. They are not raids.
fn explosive(effect: &str) -> Option<Explosive> {
    let (folder, file) = effect.rsplit_once('/')?;
    if folder.contains("/npc/") || folder.contains("/vehicles/") && !folder.contains("mlrs") {
        return None;
    }
    if file.starts_with("rocket_explosion") {
        return Some(Explosive::Rocket);
    }
    if file.starts_with("c4_explosion") {
        return Some(Explosive::C4);
    }
    if file.starts_with("satchel-charge-explosion") {
        return Some(Explosive::Satchel);
    }
    [
        "pfx_mlrs_rocket_explosion",
        "beancan_grenade_explosion",
        "40mm_he_explosion",
        "cannonball_explosion",
        "boulder_explosion",
    ]
    .iter()
    .any(|start| file.starts_with(start))
    .then_some(Explosive::Other)
}

/// True for the ID of a real player. NPCs have small numbers.
fn is_player(steam_id: u64) -> bool {
    steam_id / 10_000_000_000 == 7_656_119
}

/// Some servers send this number in place of the team of every other player. It says
/// nothing about the team.
const HIDDEN_TEAM: u64 = u64::MAX;

/// Clan and team of a player, without the numbers that mean none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Group {
    clan: Option<i64>,
    team: Option<u64>,
}

impl Group {
    fn update(&mut self, affiliation: &AffiliationComponent) {
        if let Some(clan) = affiliation.clan_id.0.map(|id| id.0).filter(|id| *id != 0) {
            self.clan = Some(clan);
        }
        let team = affiliation.team_id.0.map(|id| id.0);
        if let Some(team) = team.filter(|id| *id != 0 && *id != HIDDEN_TEAM) {
            self.team = Some(team);
        }
    }

    fn shares(self, other: Self) -> bool {
        (self.clan.is_some() && self.clan == other.clan)
            || (self.team.is_some() && self.team == other.team)
    }
}

/// One explosive with its place.
#[derive(Debug, Clone, Copy)]
struct Blast {
    step: usize,
    place: Option<(f32, f32)>,
}

/// Collects the summary while the demo is decoded.
struct OverviewSink {
    catalog: PlayerCatalog,
    /// First error of the player catalog, which ends the decode.
    error: Option<ReplayError>,
    steam_ids: FxHashMap<EntityKey, u64>,
    groups: FxHashMap<u64, Group>,
    died: FxHashSet<EntityKey>,
    disconnected: FxHashSet<EntityKey>,
    next_seq: u64,
    chat: u32,
    explosives: Explosives,
    blasts: Vec<Blast>,
    /// Time step and Steam ID of each death.
    deaths: Vec<(usize, u64)>,
}

fn step_of(t_ms: u64) -> usize {
    usize::try_from(t_ms / STEP_MS).unwrap_or(usize::MAX)
}

impl OverviewSink {
    fn new() -> Self {
        Self {
            catalog: PlayerCatalog::new(None),
            error: None,
            steam_ids: FxHashMap::default(),
            groups: FxHashMap::default(),
            died: FxHashSet::default(),
            disconnected: FxHashSet::default(),
            next_seq: 0,
            chat: 0,
            explosives: Explosives::default(),
            blasts: Vec::new(),
            deaths: Vec::new(),
        }
    }

    fn components(&mut self, entity: EntityKey, components: &ComponentMap) {
        if let Some(steam_id) = components
            .player
            .as_ref()
            .and_then(|player| player.steam_id.0)
        {
            self.steam_ids.insert(entity, steam_id.0);
        }
        if let Some(affiliation) = &components.affiliation
            && let Some(steam_id) = self.steam_ids.get(&entity)
        {
            self.groups
                .entry(*steam_id)
                .or_default()
                .update(affiliation);
        }
    }

    fn effect(&mut self, fx: &FxEvent) {
        let Some(kind) = fx.pooled_string_name.0.as_deref().and_then(explosive) else {
            return;
        };
        *match kind {
            Explosive::Rocket => &mut self.explosives.rockets,
            Explosive::C4 => &mut self.explosives.c4,
            Explosive::Satchel => &mut self.explosives.satchels,
            Explosive::Other => &mut self.explosives.other,
        } += 1;
        let at = |value: Option<F32>| value.map_or(0.0, F32::get);
        self.blasts.push(Blast {
            step: step_of(fx.t_ms),
            place: fx.origin.0.map(|[x, _, z]| (at(x), at(z))),
        });
    }

    fn finish(self, header: Header) -> DemoOverview {
        let recorder = recorder_from_client(header.local_client_id).or(self.catalog.recorder);
        let people = self.catalog.into_values();
        let steps = step_of(header.duration_ms).saturating_add(1);
        let raid_timeline = histogram(self.blasts.iter().map(|blast| blast.step), steps);
        let deaths: Vec<_> = self
            .deaths
            .iter()
            .filter(|(_, steam_id)| is_player(*steam_id))
            .collect();
        let events = Events {
            deaths: count(deaths.len()),
            recorder_deaths: count(
                deaths
                    .iter()
                    .filter(|(_, steam_id)| Some(*steam_id) == recorder)
                    .count(),
            ),
            explosives: self.explosives,
            step_ms: STEP_MS,
            death_timeline: histogram(deaths.iter().map(|(step, _)| *step), steps),
            raid: busiest_raid(&raid_timeline, &self.blasts),
            raid_timeline,
        };
        DemoOverview {
            duration_ms: Some(header.duration_ms),
            recorded_at: header.recorded_unix(),
            level: header.level,
            level_size: header.level_size,
            level_seed: header.level_seed,
            ..summary(recorder, &people, &self.groups, self.chat, Some(events))
        }
    }
}

impl Sink for OverviewSink {
    fn before_event(&mut self, world: &World, event: &Event) -> Result<(), ContractError> {
        let rows = derive_activity(
            world.entities(),
            event,
            &mut self.died,
            &mut self.disconnected,
            &mut self.next_seq,
        );
        for row in rows {
            if row.kind == ActivityKind::Died
                && let Some(steam_id) = row.steam_id.0
            {
                self.deaths.push((step_of(row.t_ms), steam_id.0));
            }
        }
        Ok(())
    }

    fn event(&mut self, event: Event) {
        match &event {
            Event::Spawn(body) => self.components(body.entity, &body.components),
            Event::Patch(body) => self.components(body.entity, &body.set),
            Event::Remove(body) => {
                self.steam_ids.remove(&body.entity);
            }
            Event::Chat(_) => self.chat += 1,
            Event::Fx(fx) => return self.effect(fx),
            Event::Stat(_) => {}
            _ => return,
        }
        if let Err(error) = self.catalog.observe(&event) {
            self.error.get_or_insert(error);
        }
    }

    // Positions of moving entities do not matter here.
    fn transform_patch(&mut self, _patch: TransformPatch) {}
}

fn count(items: usize) -> u32 {
    u32::try_from(items).unwrap_or(u32::MAX)
}

/// Number of items in each step.
fn histogram(items: impl Iterator<Item = usize>, steps: usize) -> Vec<u32> {
    let mut counts = vec![0_u32; steps];
    for step in items {
        if let Some(count) = counts.get_mut(step) {
            *count += 1;
        }
    }
    counts
}

/// Start and place of the time window with the most explosives.
fn busiest_raid(timeline: &[u32], blasts: &[Blast]) -> Option<RaidSpot> {
    let width = RAID_STEPS.min(timeline.len());
    let sum = |start: usize| timeline[start..start + width].iter().sum::<u32>();
    // The first of equal windows, so the raid does not start before its start.
    let mut best = 0;
    for start in 1..=timeline.len().checked_sub(width)? {
        if sum(start) > sum(best) {
            best = start;
        }
    }
    let window = best..best + width;
    let inside = || blasts.iter().filter(|blast| window.contains(&blast.step));
    let first = inside().map(|blast| blast.step).min()?;
    let median = |mut values: Vec<f32>| {
        values.sort_by(f32::total_cmp);
        values.get(values.len() / 2).copied()
    };
    Some(RaidSpot {
        start_ms: first as u64 * STEP_MS,
        x: median(
            inside()
                .filter_map(|blast| blast.place.map(|(x, _)| x))
                .collect(),
        )?,
        z: median(
            inside()
                .filter_map(|blast| blast.place.map(|(_, z)| z))
                .collect(),
        )?,
    })
}

fn summary(
    recorder: Option<u64>,
    people: &[PlayerCatalogEntry],
    groups: &FxHashMap<u64, Group>,
    chat: u32,
    events: Option<Events>,
) -> DemoOverview {
    let person = |steam_id: u64| Person {
        steam_id: steam_id.to_string(),
        name: people
            .iter()
            .find(|entry| entry.steam_id.0 == steam_id)
            .and_then(|entry| {
                let mut names = entry.observations.iter().rev();
                names.find_map(|observation| observation.name.0.clone())
            }),
    };
    let own = recorder
        .and_then(|id| groups.get(&id))
        .copied()
        .unwrap_or_default();
    let mut mates: Vec<Person> = groups
        .iter()
        .filter(|(id, group)| Some(**id) != recorder && is_player(**id) && group.shares(own))
        .map(|(id, _)| person(*id))
        .collect();
    mates.sort_by_key(|mate| {
        let name = mate.name.as_ref().map(|name| name.to_lowercase());
        (name.is_none(), name, mate.steam_id.clone())
    });
    DemoOverview {
        duration_ms: None,
        recorded_at: None,
        level: None,
        level_size: None,
        level_seed: None,
        recorder: recorder.map(person),
        mates,
        players: people
            .iter()
            .filter(|entry| is_player(entry.steam_id.0))
            .count(),
        chat,
        events,
    }
}

/// Summary of a demo or a `.rustpack` file.
///
/// The whole demo is decoded. A `.rustpack` file without the recorded demo
/// returns only what its replay lists: players and chat.
///
/// # Errors
///
/// Returns [`ReplayError`] when the file cannot be read or decoded.
pub fn demo_overview(path: &Path) -> Result<DemoOverview, ReplayError> {
    let raw = if is_pack(path) {
        let pack = PackFile::open(path)?;
        if pack.demo().is_none() {
            return pack_overview(&pack);
        }
        pack.read_demo()?
    } else {
        crate::demo::read_demo_bytes(path)?
    };
    let header = crate::demo::scan_demo_bytes(&raw)?.0;
    let mut sink = OverviewSink::new();
    drive_demo(&raw, &mut sink, |sink| {
        sink.error.take().map_or(Ok(ControlFlow::Continue(())), Err)
    })?;
    Ok(sink.finish(header))
}

fn pack_overview(pack: &PackFile) -> Result<DemoOverview, ReplayError> {
    let manifest = pack.manifest()?;
    let recorder = manifest["demo"]["recorderId"].as_str();
    let number = |value: &serde_json::Value| value.as_u64().and_then(|it| u32::try_from(it).ok());
    let people = pack.players()?;
    let chat = count(pack.chat()?.len());
    Ok(DemoOverview {
        duration_ms: pack.duration_ms(),
        level: manifest["map"]["name"].as_str().map(str::to_owned),
        level_size: number(&manifest["map"]["sizeMetres"]),
        level_seed: number(&manifest["map"]["seed"]),
        ..summary(
            recorder.and_then(|id| id.parse().ok()),
            &people,
            &FxHashMap::default(),
            chat,
            None,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{I64Str, Req, U64Str};

    #[test]
    fn effects_count_as_the_tool_that_made_them() {
        let kind = |name: &str| explosive(&format!("assets/{name}.prefab"));
        assert_eq!(
            kind("prefabs/weapons/rocketlauncher/effects/rocket_explosion_hv"),
            Some(Explosive::Rocket)
        );
        assert_eq!(
            kind("prefabs/tools/c4/effects/c4_explosion"),
            Some(Explosive::C4)
        );
        assert_eq!(
            kind("prefabs/weapons/satchelcharge/effects/satchel-charge-explosion"),
            Some(Explosive::Satchel)
        );
        assert_eq!(
            kind("content/vehicles/mlrs/effects/pfx_mlrs_rocket_explosion_ground"),
            Some(Explosive::Other)
        );
        for other in [
            "prefabs/tools/c4/effects/c4_stick",
            "prefabs/npc/patrol helicopter/effects/rocket_explosion",
            "content/vehicles/minicopter/effects/mincopter_explosion",
            "prefabs/weapons/f1 grenade/effects/f1grenade_explosion",
        ] {
            assert_eq!(kind(other), None, "{other}");
        }
    }

    #[test]
    fn the_busiest_raid_starts_with_its_first_explosive() {
        let blast = |step, x| Blast {
            step,
            place: Some((x, -x)),
        };
        let mut blasts = vec![blast(2, 900.0)];
        blasts.extend([40, 41, 41, 50].map(|step| blast(step, 100.0)));
        let timeline = histogram(blasts.iter().map(|blast| blast.step), 60);
        assert_eq!(timeline.iter().sum::<u32>(), 5);
        assert_eq!(
            busiest_raid(&timeline, &blasts),
            Some(RaidSpot {
                start_ms: 400_000,
                x: 100.0,
                z: -100.0
            })
        );
        // A short recording has fewer steps than one window.
        assert_eq!(busiest_raid(&[0, 0], &[]), None);
    }

    #[test]
    fn the_number_of_a_hidden_team_makes_no_group() {
        let seen = |teams: &[u64]| {
            let mut group = Group::default();
            for team in teams {
                group.update(&AffiliationComponent {
                    clan_id: Req(Some(I64Str(0))),
                    team_id: Req(Some(U64Str(*team))),
                });
            }
            group
        };
        let hidden = seen(&[HIDDEN_TEAM]);
        assert!(!hidden.shares(hidden));
        // A team that was known before stays known.
        assert!(seen(&[5, HIDDEN_TEAM]).shares(seen(&[5])));
    }

    #[test]
    fn mates_share_a_clan_or_a_team_with_the_recorder() {
        let me = 76_561_198_000_000_001;
        let group = |clan, team| Group { clan, team };
        let groups = FxHashMap::from_iter([
            (me, group(Some(7), Some(1))),
            (me + 1, group(Some(7), None)),
            (me + 2, group(None, Some(1))),
            (me + 3, group(Some(8), Some(2))),
            // An NPC never counts as a mate.
            (12, group(Some(7), None)),
        ]);
        let found = summary(Some(me), &[], &groups, 3, None);
        let ids: Vec<_> = found
            .mates
            .iter()
            .map(|mate| mate.steam_id.clone())
            .collect();
        assert_eq!(ids, [(me + 1).to_string(), (me + 2).to_string()]);
        // Without a group, nobody is a mate.
        assert_eq!(
            summary(Some(me + 9), &[], &groups, 0, None).mates,
            Vec::new()
        );
    }
}
