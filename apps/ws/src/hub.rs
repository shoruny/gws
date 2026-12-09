//! 多租户房间管理：按 `kid` 彻底隔离的连接注册、房间切换与 Echo 广播。
//!
//! 结构分两层：
//! - [`HubManager`] 持有 `DashMap<kid, Arc<TenantHub>>`，每个 `kid`（即 JWT
//!   Header 中的租户标识 `backend_id`）对应一个独立的房间空间；不同 `kid`
//!   的同名房间是 DashMap 中互不相交的条目，天然隔离、互不可见。
//! - [`TenantHub`] 持有 `rooms: RwLock<HashMap<房间名, HashMap<ConnId, 发送端>>>`，
//!   记录该租户下每个房间的全部连接。发送端是 `mpsc::UnboundedSender<String>`，
//!   由 Phase 5 的 WebSocket 写任务持有接收端并实际写出消息。
//!
//! 并发说明：`DashMap` 本身线程安全，`TenantHub.rooms` 用 `tokio::sync::RwLock`
//! 保护——广播走读锁（可并发），注册/切换/断开走写锁（结构变更互斥）。
//! 广播时先在读锁内克隆发送端列表再释放锁后逐个发送：`UnboundedSender::send`
//! 本身同步且不阻塞，但锁外发送可以避免发送动作占用临界区；发送失败（接收端
//! 已关闭）的连接由 `disconnect` 统一清理，这里直接忽略错误。
//!
//! 不变式：`rooms` 中不保留空成员表——连接移除/迁出导致房间为空时立即删除
//! 该房间条目；租户下所有房间为空时，`disconnect` 再删除该 `kid` 的租户条目。

use std::collections::HashMap;
use std::sync::Arc;

use dashmap::DashMap;
use tokio::sync::{mpsc, RwLock};
use uuid::Uuid;

use crate::protocol::DEFAULT_ROOM;

/// 单个房间内的连接表：连接 ID -> 该连接写任务的发送端。
type RoomMembers = HashMap<Uuid, mpsc::UnboundedSender<String>>;

/// 单个租户（`kid`）的房间管理单元：房间名到成员表的映射（不保留空房间）。
pub struct TenantHub {
    rooms: RwLock<HashMap<String, RoomMembers>>,
}

/// 全部租户的管理器：`kid` -> 该租户的房间中心。Phase 5 将以
/// `Arc<HubManager>` 形式放入 Axum 的共享 State 供各连接并发使用。
#[derive(Default)]
pub struct HubManager {
    tenants: DashMap<String, Arc<TenantHub>>,
}

impl TenantHub {
    pub fn new() -> Self {
        Self {
            rooms: RwLock::new(HashMap::new()),
        }
    }

    /// 把连接加入指定房间（已在房间内则替换其发送端）。
    async fn add_to_room(&self, room: &str, conn_id: Uuid, tx: mpsc::UnboundedSender<String>) {
        let mut rooms = self.rooms.write().await;
        rooms
            .entry(room.to_string())
            .or_default()
            .insert(conn_id, tx);
    }

    /// 把连接从指定房间移除；房间因此变空时删除该房间条目。
    async fn remove_from_room(&self, room: &str, conn_id: Uuid) {
        let mut rooms = self.rooms.write().await;
        remove_and_cleanup_empty_room(&mut rooms, room, conn_id);
    }

    /// 把连接从 `old_room` 迁到 `new_room`（两房间相同时退化为确认在房间内），
    /// 并顺带清理迁出后变空的旧房间。
    async fn move_connection(
        &self,
        conn_id: Uuid,
        old_room: &str,
        new_room: &str,
        tx: mpsc::UnboundedSender<String>,
    ) {
        if old_room == new_room {
            self.add_to_room(new_room, conn_id, tx).await;
            return;
        }
        let mut rooms = self.rooms.write().await;
        remove_and_cleanup_empty_room(&mut rooms, old_room, conn_id);
        rooms
            .entry(new_room.to_string())
            .or_default()
            .insert(conn_id, tx);
    }
}

/// 从 `rooms` 中删除连接；删除后成员表为空则连房间条目一起删（保持无空房间不变式）。
fn remove_and_cleanup_empty_room(
    rooms: &mut HashMap<String, RoomMembers>,
    room: &str,
    conn_id: Uuid,
) {
    let became_empty = match rooms.get_mut(room) {
        Some(members) => {
            members.remove(&conn_id);
            members.is_empty()
        }
        None => false,
    };
    if became_empty {
        rooms.remove(room);
    }
}

impl HubManager {
    pub fn new() -> Self {
        Self {
            tenants: DashMap::new(),
        }
    }

    /// 取租户（不存在返回 `None`，不创建）——供只读操作与断开清理使用，
    /// 避免为不存在的 `kid` 白白创建空租户。
    fn get_tenant(&self, kid: &str) -> Option<Arc<TenantHub>> {
        self.tenants.get(kid).map(|tenant| Arc::clone(&tenant))
    }

    /// 取租户，不存在则创建一个新的（并发下只会创建一个）。
    fn get_or_create_tenant(&self, kid: &str) -> Arc<TenantHub> {
        use dashmap::mapref::entry::Entry;

        match self.tenants.entry(kid.to_string()) {
            Entry::Occupied(entry) => Arc::clone(entry.get()),
            Entry::Vacant(entry) => {
                let stored = entry.insert(Arc::new(TenantHub::new()));
                Arc::clone(&stored)
            }
        }
    }

    /// 新连接注册：加入该 `kid` 下的默认大厅 `"Lobby"` 房间。
    pub async fn register(&self, kid: &str, conn_id: Uuid, tx: mpsc::UnboundedSender<String>) {
        self.get_or_create_tenant(kid)
            .add_to_room(DEFAULT_ROOM, conn_id, tx)
            .await;
    }

    /// 切换房间：从 `old_room` 移除并加入 `new_room`，旧房间变空时自动清理。
    pub async fn join_room(
        &self,
        kid: &str,
        conn_id: Uuid,
        old_room: &str,
        new_room: &str,
        tx: mpsc::UnboundedSender<String>,
    ) {
        self.get_or_create_tenant(kid)
            .move_connection(conn_id, old_room, new_room, tx)
            .await;
    }

    /// 离开当前房间并回到默认大厅 `"Lobby"`（已在大厅时为幂等操作）。
    pub async fn leave_room(
        &self,
        kid: &str,
        conn_id: Uuid,
        old_room: &str,
        tx: mpsc::UnboundedSender<String>,
    ) {
        self.join_room(kid, conn_id, old_room, DEFAULT_ROOM, tx)
            .await;
    }

    /// 向同 `kid` 同 `room` 的全部连接广播 `text`（含发送者本人，Echo 语义）。
    /// `kid` 或房间不存在时为无操作；发送端已关闭的连接静默跳过，
    /// 其清理统一由 [`HubManager::disconnect`] 负责。
    pub async fn broadcast(&self, kid: &str, room: &str, text: &str) {
        let Some(tenant) = self.get_tenant(kid) else {
            return;
        };
        // 先克隆发送端列表并释放读锁，再逐个发送，避免发送占用临界区。
        let senders: Vec<mpsc::UnboundedSender<String>> = {
            let rooms = tenant.rooms.read().await;
            match rooms.get(room) {
                Some(members) => members.values().cloned().collect(),
                None => return,
            }
        };
        for tx in senders {
            let _ = tx.send(text.to_string());
        }
    }

    /// 断开清理：移除连接、清理空房间；租户下无任何房间时连租户条目一并删除，
    /// 使该 `kid` 后续重新注册时得到全新的空租户。不存在的 `kid`/连接为无操作。
    pub async fn disconnect(&self, kid: &str, conn_id: Uuid, current_room: &str) {
        let Some(tenant) = self.get_tenant(kid) else {
            return;
        };
        tenant.remove_from_room(current_room, conn_id).await;
        if tenant.rooms.read().await.is_empty() {
            // ptr_eq 守卫：仅当映射中仍是同一租户 Arc 时才删除，
            // 并发下已重建的租户不会被误删（极端竞态下至多漏删一个空租户，
            // 后续该 kid 的断开清理仍会处理，不影响隔离正确性）。
            self.tenants
                .remove_if(kid, |_, current| Arc::ptr_eq(current, &tenant));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造一对连接：一侧是连接 ID 与发给 Hub 的发送端，另一侧是测试读取的接收端。
    fn make_connection() -> (
        Uuid,
        mpsc::UnboundedSender<String>,
        mpsc::UnboundedReceiver<String>,
    ) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Uuid::new_v4(), tx, rx)
    }

    fn assert_received(rx: &mut mpsc::UnboundedReceiver<String>, expected: &str) {
        assert_eq!(rx.try_recv(), Ok(expected.to_string()));
    }

    fn assert_no_message(rx: &mut mpsc::UnboundedReceiver<String>) {
        assert!(
            matches!(rx.try_recv(), Err(mpsc::error::TryRecvError::Empty)),
            "expected no message, but receiver was not empty"
        );
    }

    /// 读取并排序某租户当前房间名列表（用于断言空房间清理结果）。
    async fn room_names(hub: &HubManager, kid: &str) -> Vec<String> {
        let tenant = hub.get_tenant(kid).expect("tenant should exist");
        let rooms = tenant.rooms.read().await;
        let mut names: Vec<String> = rooms.keys().cloned().collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn register_puts_connection_in_lobby_and_broadcast_includes_sender() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();

        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.register("kid-a", conn_b, tx_b.clone()).await;
        assert_eq!(room_names(&hub, "kid-a").await, vec!["Lobby".to_string()]);

        // 未 join 直接发消息即在 Lobby；广播含发送者本人在内的全部同房间连接。
        hub.broadcast("kid-a", "Lobby", "hello lobby").await;
        assert_received(&mut rx_a, "hello lobby");
        assert_received(&mut rx_b, "hello lobby");
        assert_no_message(&mut rx_a);
        assert_no_message(&mut rx_b);
    }

    #[tokio::test]
    async fn different_kids_same_room_name_are_isolated() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();

        // 大厅同名隔离：两个 kid 各自注册到同名 "Lobby"，互不可见。
        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.register("kid-b", conn_b, tx_b.clone()).await;
        hub.broadcast("kid-a", "Lobby", "for a only").await;
        assert_received(&mut rx_a, "for a only");
        assert_no_message(&mut rx_b);

        // 自定义同名房间隔离：切到同名 "room1" 后依然完全隔离。
        hub.join_room("kid-a", conn_a, "Lobby", "room1", tx_a.clone())
            .await;
        hub.join_room("kid-b", conn_b, "Lobby", "room1", tx_b.clone())
            .await;
        hub.broadcast("kid-b", "room1", "for b room1").await;
        assert_received(&mut rx_b, "for b room1");
        assert_no_message(&mut rx_a);
    }

    #[tokio::test]
    async fn join_room_switches_and_cleans_old_room() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();

        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.register("kid-a", conn_b, tx_b.clone()).await;

        // A 切到 room1 后消息只在新房间内可见（含发送者本人）。
        hub.join_room("kid-a", conn_a, "Lobby", "room1", tx_a.clone())
            .await;
        hub.broadcast("kid-a", "room1", "room1 msg").await;
        assert_received(&mut rx_a, "room1 msg");
        assert_no_message(&mut rx_b);

        // 切换后大厅只剩 B：A 不再收到大厅广播。
        hub.broadcast("kid-a", "Lobby", "lobby msg").await;
        assert_received(&mut rx_b, "lobby msg");
        assert_no_message(&mut rx_a);

        // 重复加入同一房间幂等：不产生重复成员、不重复投递。
        hub.join_room("kid-a", conn_a, "room1", "room1", tx_a.clone())
            .await;
        hub.broadcast("kid-a", "room1", "again").await;
        assert_received(&mut rx_a, "again");
        assert_no_message(&mut rx_a);

        // A 迁出大厅使大厅成员减少；最后一人迁出后空房间应被清理。
        hub.join_room("kid-a", conn_b, "Lobby", "room1", tx_b.clone())
            .await;
        assert_eq!(room_names(&hub, "kid-a").await, vec!["room1".to_string()]);
    }

    #[tokio::test]
    async fn leave_room_returns_to_lobby() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();

        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.register("kid-a", conn_b, tx_b.clone()).await;
        hub.join_room("kid-a", conn_a, "Lobby", "room1", tx_a.clone())
            .await;

        // 离开 room1 回到 Lobby，之后只与大厅连接互通，并清理已空的 room1。
        hub.leave_room("kid-a", conn_a, "room1", tx_a.clone()).await;
        assert_eq!(room_names(&hub, "kid-a").await, vec!["Lobby".to_string()]);
        hub.broadcast("kid-a", "Lobby", "back to lobby").await;
        assert_received(&mut rx_a, "back to lobby");
        assert_received(&mut rx_b, "back to lobby");

        // 已在大厅时 leave 为幂等操作，仍可正常收发。
        hub.leave_room("kid-a", conn_a, "Lobby", tx_a.clone()).await;
        hub.broadcast("kid-a", "Lobby", "still here").await;
        assert_received(&mut rx_a, "still here");
        assert_received(&mut rx_b, "still here");
    }

    #[tokio::test]
    async fn broadcast_reaches_same_kid_same_room_peers_only() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();
        let (conn_c, tx_c, mut rx_c) = make_connection();

        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.register("kid-a", conn_b, tx_b.clone()).await;
        hub.register("kid-a", conn_c, tx_c.clone()).await;
        hub.join_room("kid-a", conn_c, "Lobby", "room1", tx_c.clone())
            .await;

        // 同 kid 同房间（含发送者）的两人收到；同 kid 不同房间的 C 收不到。
        hub.broadcast("kid-a", "Lobby", "echo").await;
        assert_received(&mut rx_a, "echo");
        assert_received(&mut rx_b, "echo");
        assert_no_message(&mut rx_c);
    }

    #[tokio::test]
    async fn disconnect_removes_connection_cleans_room_and_tenant() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        let (conn_b, tx_b, mut rx_b) = make_connection();

        hub.register("kid-a", conn_a, tx_a.clone()).await;
        hub.join_room("kid-a", conn_a, "Lobby", "room1", tx_a.clone())
            .await;
        hub.register("kid-a", conn_b, tx_b.clone()).await;

        // 断开 A 后 room1 变空被清理，A 不再收到任何消息，租户仍有大厅成员而存续。
        hub.disconnect("kid-a", conn_a, "room1").await;
        assert_eq!(room_names(&hub, "kid-a").await, vec!["Lobby".to_string()]);
        hub.broadcast("kid-a", "room1", "anyone?").await;
        hub.broadcast("kid-a", "Lobby", "lobby only").await;
        assert_no_message(&mut rx_a);
        assert_received(&mut rx_b, "lobby only");

        // 断开最后一个连接后空租户条目被清理。
        hub.disconnect("kid-a", conn_b, "Lobby").await;
        assert!(hub.get_tenant("kid-a").is_none());

        // 清理后同一 kid 重新注册得到全新租户，大厅广播正常且不再串扰旧连接。
        let (conn_new, tx_new, mut rx_new) = make_connection();
        hub.register("kid-a", conn_new, tx_new.clone()).await;
        hub.broadcast("kid-a", "Lobby", "fresh tenant").await;
        assert_received(&mut rx_new, "fresh tenant");
        assert_no_message(&mut rx_a);
        assert_no_message(&mut rx_b);
    }

    #[tokio::test]
    async fn broadcast_to_missing_tenant_or_room_is_noop() {
        let hub = HubManager::new();
        let (conn_a, tx_a, mut rx_a) = make_connection();
        hub.register("kid-a", conn_a, tx_a.clone()).await;

        // 不存在的 kid、不存在的房间：均无操作、不 panic、不创建租户。
        hub.broadcast("kid-missing", "Lobby", "nobody").await;
        hub.broadcast("kid-a", "no-such-room", "nobody").await;
        assert_no_message(&mut rx_a);
        assert!(hub.get_tenant("kid-missing").is_none());

        // 对不存在租户的断开同样是无操作。
        hub.disconnect("kid-missing", Uuid::new_v4(), "Lobby").await;
        assert!(hub.get_tenant("kid-missing").is_none());
    }
}
