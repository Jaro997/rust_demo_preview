//! RPC records: inventory updates, player model states, animation signals, and emotes.
//!
//! Method IDs that the table does not list are recorded as unsupported and
//! skipped.
//!
//! A method hash is the first little-endian `u32` of the MD5 of the lower-case
//! method name. The arguments of all methods but the first two come from the server
//! code of the game. Source for the field numbers of the first two: not recorded.
//!
//! | Method hash | Method | Arguments |
//! | --- | --- | --- |
//! | 1,571,447,769 | `UpdateItemContainer` | 1 `updateType` (varint), 2 `container` (length-delimited) |
//! | 3,559,537,971 | `UpdateItem` | 1 `item` (length-delimited) |
//! | 1,779,218,792 | `OnModelState` | the fields of `ModelState` |
//! | 2,406,343,387 | `SignalFromServerEx` | `[u32 signal][u32 length][UTF-8 text][u64 source Steam ID]` |
//! | 1,474,532,722 | `SignalFromServer` | `[u32 signal][u64 source Steam ID]` |
//! | 2,929,871,358 | `Client_StartGesture` | `[u32 gesture ID]` |
//! | 2,884,948,651 | `Client_RemoteCancelledGesture` | none |
//! | 313,155,704 | `OnRPSResult` | `[i32 outcome][i32 hand]` |
//!
//! Every RPC body starts with `[u64 target][u32 method]`.

use super::super::diagnostics::DecoderSession;
use super::super::entity::item::{ItemScope, decode_item, decode_item_container};
use super::super::entity::player::decode_model_state;
use super::super::fields::{SeenFields, SmallSet, check_collection_len, read_text_fixed};
use super::super::observation::{EmoteChange, InventoryUpdate, SignalPayload, StatPayload};
use crate::contract::ModelStateComponent;
use crate::limits::MAX_STRING_BYTES;
use crate::wire::{WireError, WireReader, WireType};

/// Stable 32-bit hash of the `UpdateItemContainer` RPC method name. The game
/// build is not recorded.
pub(crate) const METHOD_UPDATE_ITEM_CONTAINER: u32 = 1_571_447_769;

/// Stable 32-bit hash of the `UpdateItem` RPC method name. The game build is not
/// recorded.
pub(crate) const METHOD_UPDATE_ITEM: u32 = 3_559_537_971;

/// Hash of the `OnModelState` RPC method name.
pub(crate) const METHOD_MODEL_STATE: u32 = 1_779_218_792;

/// Hash of the `SignalFromServerEx` RPC method name.
pub(crate) const METHOD_SIGNAL_TEXT: u32 = 2_406_343_387;

/// Hash of the `SignalFromServer` RPC method name, the form without text.
pub(crate) const METHOD_SIGNAL: u32 = 1_474_532_722;

/// Hash of the `Client_StartGesture` RPC method name.
pub(crate) const METHOD_EMOTE_START: u32 = 2_929_871_358;

/// Hash of the `Client_RemoteCancelledGesture` RPC method name.
pub(crate) const METHOD_EMOTE_CANCEL: u32 = 2_884_948_651;

/// Hash of the `OnRPSResult` RPC method name, the end of a game of rock, paper,
/// scissors.
pub(crate) const METHOD_RPS_RESULT: u32 = 313_155_704;

/// What one RPC says about its target entity.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RpcBody {
    /// Container contents of a player.
    Inventory(InventoryUpdate),
    /// New model state of a player.
    ModelState(ModelStateComponent),
    /// Animation signal of an entity.
    Signal(SignalPayload),
    /// Change of the emote of a player.
    Emote(EmoteChange),
}

/// The target of an RPC and what the RPC says about it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RpcPrimary {
    /// Target network id.
    pub(crate) target: u64,
    /// Decoded arguments.
    pub(crate) body: RpcBody,
}

/// Output of one RPC record: what it says about its target, and every ownership
/// stat.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RpcOutcome {
    /// Ownership stats decoded from item ownership properties.
    pub(crate) stats: Vec<StatPayload>,
    /// Decoded arguments when the method says something about its target.
    pub(crate) primary: Option<RpcPrimary>,
}

fn decode_update_item_container(
    session: &mut DecoderSession,
    reader: &mut WireReader<'_>,
    t_ms: u64,
) -> Result<(Option<RpcBody>, Vec<StatPayload>), WireError> {
    let mut stats = Vec::new();
    let mut update_type: Option<i32> = None;
    let mut pending: Vec<WireReader<'_>> = Vec::new();
    let mut seen = SeenFields::default();
    while let Some((field, wire)) = reader.read_key()? {
        match field {
            1 => {
                reader.expect_wire(field, wire, WireType::Varint)?;
                seen.check(field, reader)?;
                update_type = Some(reader.read_int32()?);
            }
            2 => {
                reader.expect_wire(field, wire, WireType::LengthDelimited)?;
                check_collection_len(reader, pending.len(), "UpdateItemContainer.containers")?;
                pending.push(reader.submessage(false)?);
            }
            _ => {
                reader.skip(wire)?;
                session.note_unsupported_field("UpdateItemContainer", field);
            }
        }
    }
    if update_type != Some(1) {
        session.note_unsupported("RPCMessage.inventoryUpdateType");
        return Ok((None, stats));
    }
    let mut containers = Vec::new();
    let mut seen_containers = SmallSet::<u64>::default();
    let mut seen_uids = SmallSet::<u64>::default();
    for mut child in pending {
        let container = decode_item_container(
            session,
            &mut child,
            t_ms,
            &mut stats,
            ItemScope {
                seen_uids: Some(&mut seen_uids),
                context: "RPCMessage.UpdateItemContainer",
                include_metadata: true,
            },
        )?;
        if let Some(uid) = container.uid.0.as_ref().map(|u| u.0)
            && !seen_containers.insert(uid)
        {
            return Err(reader.fail("duplicate container UID in inventory RPC"));
        }
        containers.push(container);
    }
    session.note_inventory_rpc();
    Ok((
        Some(RpcBody::Inventory(InventoryUpdate { containers })),
        stats,
    ))
}

fn decode_update_item(
    session: &mut DecoderSession,
    reader: &mut WireReader<'_>,
    t_ms: u64,
) -> Result<Vec<StatPayload>, WireError> {
    let mut stats = Vec::new();
    let mut seen = SeenFields::default();
    let mut seen_item = false;
    while let Some((field, wire)) = reader.read_key()? {
        if field == 1 {
            reader.expect_wire(field, wire, WireType::LengthDelimited)?;
            seen.check(field, reader)?;
            seen_item = true;
            let mut child = reader.submessage(false)?;
            decode_item(
                session,
                &mut child,
                t_ms,
                &mut stats,
                ItemScope {
                    seen_uids: None,
                    context: "RPCMessage.UpdateItem",
                    include_metadata: false,
                },
            )?;
        } else {
            session.skip_unsupported_field(reader, "UpdateItem", field, wire)?;
        }
    }
    if !seen_item {
        return Err(reader.fail("UpdateItem requires its item message"));
    }
    session.note_unsupported("UpdateItem.itemProjection");
    Ok(stats)
}

/// Read the arguments of a signal RPC. The Steam ID of the client that caused
/// the signal follows; it repeats the player who holds the entity, or is zero.
fn decode_signal(reader: &mut WireReader<'_>, with_text: bool) -> Result<SignalPayload, WireError> {
    let signal = reader.read_fixed32()?;
    let text = if with_text {
        read_text_fixed(reader, "signal text", MAX_STRING_BYTES, false)?
    } else {
        String::new()
    };
    if reader.remaining() != 8 {
        return Err(reader.fail("a signal must end with its uint64 source"));
    }
    reader.skip_raw(8)?;
    Ok(SignalPayload {
        signal,
        text: (!text.is_empty()).then_some(text),
    })
}

/// Read the arguments of an emote RPC. An emote is decoration, so arguments of
/// another length are reported and skipped, and the demo still opens.
fn decode_emote(
    session: &mut DecoderSession,
    reader: &mut WireReader<'_>,
    method: u32,
) -> Result<Option<EmoteChange>, WireError> {
    Ok(match (method, reader.remaining()) {
        (METHOD_EMOTE_START, 4) => Some(EmoteChange::Start(reader.read_fixed32()?)),
        (METHOD_EMOTE_CANCEL, 0) => Some(EmoteChange::Cancel),
        (METHOD_RPS_RESULT, 8) => {
            let outcome = reader.read_fixed32()?.cast_signed();
            let hand = reader.read_fixed32()?.cast_signed();
            Some(EmoteChange::Rps { hand, outcome })
        }
        (_, length) => {
            session.note_unsupported(&format!("RPCMessage.method{method}"));
            reader.skip_raw(length)?;
            None
        }
    })
}

pub(crate) fn decode_rpc(
    session: &mut DecoderSession,
    reader: &mut WireReader<'_>,
    t_ms: u64,
) -> Result<RpcOutcome, WireError> {
    if reader.remaining() < 12 {
        return Err(reader.fail("RPCMessage requires uint64 target and uint32 method ID"));
    }
    let target = reader.read_fixed64()?;
    let method = reader.read_fixed32()?;
    let (body, stats) = match method {
        METHOD_UPDATE_ITEM_CONTAINER => decode_update_item_container(session, reader, t_ms)?,
        METHOD_UPDATE_ITEM => (None, decode_update_item(session, reader, t_ms)?),
        METHOD_MODEL_STATE => {
            let state = decode_model_state(session, reader)?;
            (Some(RpcBody::ModelState(state)), Vec::new())
        }
        METHOD_SIGNAL_TEXT | METHOD_SIGNAL => {
            let signal = decode_signal(reader, method == METHOD_SIGNAL_TEXT)?;
            (Some(RpcBody::Signal(signal)), Vec::new())
        }
        METHOD_EMOTE_START | METHOD_EMOTE_CANCEL | METHOD_RPS_RESULT => {
            let change = decode_emote(session, reader, method)?;
            (change.map(RpcBody::Emote), Vec::new())
        }
        _ => {
            session.note_unsupported(&format!("RPCMessage.method{method}"));
            reader.skip_raw(reader.remaining())?;
            (None, Vec::new())
        }
    };
    let primary = body.map(|body| RpcPrimary { target, body });
    Ok(RpcOutcome { stats, primary })
}
