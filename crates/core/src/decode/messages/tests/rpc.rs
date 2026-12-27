use super::*;
use crate::contract::F32;
use crate::limits::MAX_DIAGNOSTIC_FIELDS;

#[test]
fn rpc_method_hashes_are_pinned() {
    assert_eq!(METHOD_UPDATE_ITEM_CONTAINER, 1_571_447_769);
    assert_eq!(METHOD_UPDATE_ITEM, 3_559_537_971);
    assert_eq!(METHOD_MODEL_STATE, 1_779_218_792);
    assert_eq!(METHOD_SIGNAL_TEXT, 2_406_343_387);
    assert_eq!(METHOD_SIGNAL, 1_474_532_722);
    assert_eq!(METHOD_EMOTE_START, 2_929_871_358);
    assert_eq!(METHOD_EMOTE_CANCEL, 2_884_948_651);
    assert_eq!(METHOD_RPS_RESULT, 313_155_704);
    let hash = |name: &str| {
        let mut md5 = crate::md5::Md5::new();
        md5.update(name.as_bytes());
        let start = u32::from_str_radix(&md5.finish_hex()[..8], 16).expect("digits");
        start.swap_bytes()
    };
    assert_eq!(hash("client_startgesture"), METHOD_EMOTE_START);
    assert_eq!(hash("client_remotecancelledgesture"), METHOD_EMOTE_CANCEL);
    assert_eq!(hash("onrpsresult"), METHOD_RPS_RESULT);
}

#[test]
fn raw_packet_kinds_reach_their_decoders() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let position = {
        let mut body = 42_u64.to_le_bytes().to_vec();
        for value in [1.0_f32, 2.0, 3.0, 4.0, 5.0, 6.0, 0.0] {
            body.extend_from_slice(&value.to_le_bytes());
        }
        body
    };
    let voice = {
        let mut body = 7_u32.to_le_bytes().to_vec();
        body.extend_from_slice(&0_u32.to_le_bytes());
        body.extend_from_slice(&0_u32.to_le_bytes());
        body
    };
    let mut sync = le_words(&[7, 0, 2]);
    sync.extend_from_slice(&0.5_f32.to_le_bytes());
    let container = container_bytes(9, 4, &[]);
    let rpc = rpc_body(
        1,
        METHOD_UPDATE_ITEM_CONTAINER,
        &[scalar(1, 1), msg(2, &container)].concat(),
    );
    let entities = entities(&network_bytes(1), &[]);
    let mut remove = 42_u64.to_le_bytes().to_vec();
    remove.push(0);
    let cases: Vec<(u8, Vec<u8>, &str)> = vec![
        (145, entities, "entity"),
        (146, remove, "remove"),
        (147, le_words(&[1, 0, 2]), "group"),
        (148, le_words(&[1]), "token"),
        (149, rpc, "entity"),
        (
            149,
            rpc_body(1, METHOD_MODEL_STATE, &scalar(11, 1)),
            "model state",
        ),
        (
            149,
            rpc_body(1, METHOD_SIGNAL_TEXT, &signal_body(0, "", 5)),
            "signal",
        ),
        (149, rpc_body(1, METHOD_EMOTE_CANCEL, &[]), "emote"),
        (150, position, "position"),
        (152, console_body("chat.add \"0\" \"1\" \"hi\""), "chat"),
        (153, scalar(2, 5), "effect"),
        (155, scalar(7, 0), "tick"),
        (161, voice, "voice"),
        (163, le_words(&[1, 0, 0]), "flags"),
        (165, 0_u32.to_le_bytes().to_vec(), "convar"),
        (168, sync, "sync"),
        (159, le_words(&[1]), "token"),
        (160, le_words(&[2]), "token"),
    ];
    for (raw, body, expected) in cases {
        let obs = decode_one(&mut decoder, &body, raw);
        assert_eq!(obs.len(), 1, "raw {raw} emits one observation");
        let got = match &obs[0].body {
            ObservationBody::Entity(_) => "entity",
            ObservationBody::Remove { .. } => "remove",
            ObservationBody::Position { .. } => "position",
            ObservationBody::Tick(_) => "tick",
            ObservationBody::ModelState { .. } => "model state",
            ObservationBody::Signal { .. } => "signal",
            ObservationBody::Emote { .. } => "emote",
            ObservationBody::Chat(_) => "chat",
            ObservationBody::Stat(_) => "stat",
            ObservationBody::Effect(_) => "effect",
            ObservationBody::Convar(_) => "convar",
            ObservationBody::Flags(_) => "flags",
            ObservationBody::Sync(_) => "sync",
            ObservationBody::Group(_) => "group",
            ObservationBody::Token(_) => "token",
            ObservationBody::Voice(_) => "voice",
        };
        assert_eq!(got, expected, "raw {raw}");
    }
}

#[test]
fn raw_packet_kinds_map_to_the_packet_table() {
    use crate::decode::packet::PacketType;
    let expected = [
        (145, PacketType::Entities),
        (146, PacketType::Remove),
        (147, PacketType::Group),
        (148, PacketType::Token),
        (149, PacketType::Rpc),
        (150, PacketType::Position),
        (152, PacketType::Console),
        (153, PacketType::Effect),
        (155, PacketType::Tick),
        (159, PacketType::Token),
        (160, PacketType::Token),
        (161, PacketType::Voice),
        (163, PacketType::Flags),
        (165, PacketType::Convar),
        (168, PacketType::Sync),
    ];
    for (raw, kind) in expected {
        assert_eq!(PacketType::try_from(raw), Ok(kind), "raw {raw}");
    }
}

#[test]
fn rpc_target_zero_fails_at_decode() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let mut body = 0_u64.to_le_bytes().to_vec();
    body.extend_from_slice(&METHOD_UPDATE_ITEM_CONTAINER.to_le_bytes());
    // Minimal valid UpdateItemContainer primary: update_type 1 plus one container.
    let container = [scalar(1, 100), scalar(2, 24)].concat();
    let rpc_fields = [scalar(1, 1), msg(2, &container)].concat();
    body.extend_from_slice(&rpc_fields);
    decode_err(&mut decoder, &body, 149, "invalid network ID");
}

#[test]
fn inventory_rpc_type_one_emits_stat() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let owned = owned_item(2901, item_id(-144_513_264), 0, 1, "crafted", 2, "Bob");
    let belt = container_bytes(2261, 6, &[owned]);
    let payload = [scalar(1, 1), msg(2, &belt)].concat();
    let body = rpc_body(2259, METHOD_UPDATE_ITEM_CONTAINER, &payload);
    let obs = decode_one(&mut decoder, &body, 149);
    assert_eq!(obs.len(), 2, "primary plus stat, got {obs:?}");
    match &obs[0].body {
        ObservationBody::Entity(update) => {
            assert_eq!(update.network.get(), 2259);
            assert!(update.inventory_update.is_some());
        }
        other => panic!("expected entity primary, got {other:?}"),
    }
    assert!(
        matches!(obs[1].body, ObservationBody::Stat(_)),
        "the primary is followed by the ownership stat"
    );
}

#[test]
fn update_item_is_stat_only() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let owned = owned_item(3370, item_id(-1_211_166_256), 0, 64, "crafted", 2, "Bob");
    let payload = msg(1, &owned);
    let body = rpc_body(3371, METHOD_UPDATE_ITEM, &payload);
    let obs = decode_one(&mut decoder, &body, 149);
    assert_eq!(obs.len(), 1);
    assert!(matches!(obs[0].body, ObservationBody::Stat(_)));
}

#[test]
fn update_item_rejects_a_repeated_item_message() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let owned = owned_item(3370, item_id(-1_211_166_256), 0, 64, "crafted", 2, "Bob");
    let payload = [msg(1, &owned), msg(1, &owned)].concat();
    let body = rpc_body(3371, METHOD_UPDATE_ITEM, &payload);
    decode_err(
        &mut decoder,
        &body,
        149,
        "duplicate supported singular field 1",
    );
}

#[test]
fn inventory_rpc_rejects_duplicate_container_uids() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let belt = container_bytes(10, 6, &[]);
    let payload = [scalar(1, 1), msg(2, &belt), msg(2, &belt)].concat();
    let body = rpc_body(2259, METHOD_UPDATE_ITEM_CONTAINER, &payload);
    decode_err(
        &mut decoder,
        &body,
        149,
        "duplicate container UID in inventory RPC",
    );
}

#[test]
fn unknown_rpc_methods_are_bounded() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    for method in 0..MAX_DIAGNOSTIC_FIELDS + 20 {
        let method = u32::try_from(method).expect("method fits");
        let body = rpc_body(1, method, b"opaque");
        let obs = decode_one(&mut decoder, &body, 149);
        assert_eq!(obs.len(), 0);
    }
    let coverage = decoder.coverage();
    let retained = coverage
        .unsupported_fields
        .iter()
        .filter(|name| name.starts_with("RPCMessage.method"))
        .count();
    assert_eq!(retained, MAX_DIAGNOSTIC_FIELDS);
    assert!(
        coverage
            .warnings
            .iter()
            .any(|warning| warning.contains("further names are not retained"))
    );
    decode_err(
        &mut decoder,
        b"short",
        149,
        "RPCMessage requires uint64 target and uint32 method ID",
    );
}

#[test]
fn inventory_rpc_type_two_is_ignored() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let belt = container_bytes(10, 6, &[item_bytes(1, 2, 0, 1)]);
    let payload = [scalar(1, 2), msg(2, &belt), msg(2, &belt)].concat();
    let body = rpc_body(2259, METHOD_UPDATE_ITEM_CONTAINER, &payload);
    let obs = decode_one(&mut decoder, &body, 149);
    assert_eq!(obs.len(), 0);
    assert!(
        decoder
            .coverage()
            .unsupported_fields
            .iter()
            .any(|n| n.contains("inventoryUpdateType")),
        "type-two ignore stays labelled"
    );
}

#[test]
fn a_model_state_rpc_replaces_the_state_of_its_target() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let look = [fixed32_field(1, 0.5), fixed32_field(3, -1.0)].concat();
    let state = [
        fixed32_field(4, 0.25),
        msg(10, &look),
        scalar(11, 5),
        scalar(12, 128),
        // The smooth crouch amount has no contract field.
        fixed32_field(20, 1.0),
    ]
    .concat();
    let obs = decode_one(&mut decoder, &rpc_body(77, METHOD_MODEL_STATE, &state), 149);
    assert_eq!(obs.len(), 1);
    let ObservationBody::ModelState { network, state } = &obs[0].body else {
        panic!("expected a model state, got {:?}", obs[0].body);
    };
    assert_eq!(network.get(), 77);
    assert_eq!(state.flags.0, Some(5));
    assert_eq!(state.pose_type.0, Some(128));
    assert_eq!(state.water_level.0.map(F32::get), Some(0.25));
    assert_eq!(
        state.look_dir.0.map(|axes| axes.map(|v| v.map(F32::get))),
        Some([Some(0.5), Some(0.0), Some(-1.0)])
    );
    assert!(
        !decoder
            .coverage()
            .unsupported_fields
            .contains(&format!("RPCMessage.method{METHOD_MODEL_STATE}"))
    );
    // The game leaves out every default, so a player in the air has no fields.
    let obs = decode_one(&mut decoder, &rpc_body(77, METHOD_MODEL_STATE, &[]), 149);
    assert!(
        matches!(&obs[0].body, ObservationBody::ModelState { state, .. } if state.flags.0.is_none())
    );
}

#[test]
fn signal_rpcs_keep_the_signal_and_its_text() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let mut short = 3_u32.to_le_bytes().to_vec();
    short.extend_from_slice(&5_u64.to_le_bytes());
    let gesture = signal_body(9, "wave", 5);
    for (method, arguments, signal, text) in [
        (METHOD_SIGNAL_TEXT, signal_body(0, "", 0), 0, None),
        (METHOD_SIGNAL_TEXT, gesture, 9, Some("wave")),
        (METHOD_SIGNAL, short, 3, None),
    ] {
        let obs = decode_one(&mut decoder, &rpc_body(77, method, &arguments), 149);
        assert_eq!(obs.len(), 1);
        let ObservationBody::Signal { network, payload } = &obs[0].body else {
            panic!("expected a signal, got {:?}", obs[0].body);
        };
        assert_eq!(network.get(), 77);
        assert_eq!(
            (payload.signal, payload.text.as_deref()),
            (signal, text),
            "method {method}"
        );
    }
}

#[test]
fn damaged_signal_rpcs_are_rejected() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let whole = signal_body(9, "wave", 5);
    let mut long = whole.clone();
    long.push(0);
    let mut wrong_text = whole.clone();
    wrong_text[8] = 0xff;
    let source = "a signal must end with its uint64 source";
    for (arguments, rule) in [
        (&whole[..whole.len() - 1], source),
        (&long[..], source),
        (&wrong_text[..], "invalid signal text UTF-8"),
    ] {
        let body = rpc_body(77, METHOD_SIGNAL_TEXT, arguments);
        decode_err(&mut decoder, &body, 149, rule);
    }
    let no_target = rpc_body(0, METHOD_SIGNAL_TEXT, &whole);
    decode_err(&mut decoder, &no_target, 149, "invalid network ID");
}

#[test]
fn emote_rpcs_tell_start_cancel_and_result() {
    let mut decoder = Decoder::new(test_header(100, Some(1)), None).expect("decoder");
    let result = EmoteChange::Rps {
        hand: 2,
        outcome: 0,
    };
    for (method, arguments, expected) in [
        (
            METHOD_EMOTE_START,
            le_words(&[481_751_075]),
            EmoteChange::Start(481_751_075),
        ),
        (METHOD_EMOTE_CANCEL, Vec::new(), EmoteChange::Cancel),
        (METHOD_RPS_RESULT, le_words(&[0, 2]), result),
    ] {
        let obs = decode_one(&mut decoder, &rpc_body(77, method, &arguments), 149);
        let [one] = &obs[..] else {
            panic!("expected one observation, got {obs:?}");
        };
        let ObservationBody::Emote { network, change } = one.body else {
            panic!("expected an emote, got {:?}", one.body);
        };
        assert_eq!((network.get(), change), (77, expected));
    }
    assert_eq!(decoder.coverage().unsupported_fields, [""; 0]);
    // A game update with other arguments must not stop the whole demo.
    for (method, arguments) in [
        (METHOD_EMOTE_START, le_words(&[1, 2])),
        (METHOD_EMOTE_START, Vec::new()),
        (METHOD_EMOTE_CANCEL, le_words(&[1])),
        (METHOD_RPS_RESULT, le_words(&[1])),
    ] {
        let body = rpc_body(77, method, &arguments);
        assert_eq!(decode_one(&mut decoder, &body, 149), []);
        let name = format!("RPCMessage.method{method}");
        assert!(decoder.coverage().unsupported_fields.contains(&name));
    }
}
