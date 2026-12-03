import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "pg";
import { migrateAppMetrics, postgresAppMetrics } from "./app-metrics-store.mjs";
import { phoneTakenError } from "./phone-identity.mjs";
import { GRAPH_COLLECTIONS, PERSONAL_COLLECTIONS, assertRecordScope } from "./relationship-domain.mjs";
import { currentInvitation, invitationStatus } from "./partner-invites.mjs";

const GRAPH_TABLES = Object.freeze({
  privateAgentThreads: "private_agent_threads",
  memories: "relationship_memories", checkins: "relationship_checkins", deliveryPreferences: "delivery_preferences", pushSubscriptions: "push_subscriptions", deliveryJobs: "delivery_jobs", accountSettings: "account_settings",
  milestones: "relationship_milestones", reminders: "reminders", lists: "shared_lists", listItems: "shared_list_items",
  issues: "relationship_issues", perspectives: "issue_perspectives", summaries: "shareable_summaries", proposals: "decision_proposals",
  evaluations: "proposal_evaluations", agreements: "agreements", approvals: "agreement_approvals", commitments: "commitments",
  outcomes: "outcome_reviews", outcomeResponses: "outcome_review_responses", notifications: "notifications",
  consentEvents: "consent_events", productEvents: "product_events", togetherConversations: "together_conversations", nativePushDevices: "native_push_devices",
  spaces: "relationship_spaces", spaceItems: "relationship_space_items", photos: "relationship_photos", chatImports: "relationship_chat_imports", feedback: "product_feedback",
  characters: "relationship_characters", aiUsage: "ai_usage", togetherArchives: "together_archives", matches: "relationship_matches", purchases: "purchases", betaCodes: "beta_codes", referrals: "referrals", faceToFaceCalls: "face_to_face_calls",
});

const METERING = new Set(["productEvents", "aiUsage"]);
// Older Us messages are read on demand (together-domain's history and daily-question lookups), never with every snapshot.
const ON_DEMAND = new Set(["togetherArchives", "matches", "purchases", "betaCodes", "referrals", "faceToFaceCalls"]);

export async function createPostgresStore(databaseUrl) {
  const rawPool = new Pool({ connectionString: databaseUrl, max: Number(process.env.DB_POOL_SIZE || 5), ssl: databaseUrl.includes("localhost") ? false : { rejectUnauthorized: false } });
  const transactions = new AsyncLocalStorage();
  // Existing single-record operations participate in an outer lifecycle transaction.
  // Their local BEGIN/COMMIT must never commit the caller's multi-record operation.
  const pool = {
    query: (...args) => (transactions.getStore()?.client || rawPool).query(...args),
    connect: async () => {
      const context = transactions.getStore();
      if (!context) return rawPool.connect();
      return {
        query: (text, ...args) => {
          if (/^(begin|commit|rollback)$/i.test(text.trim())) {
            if (/^rollback$/i.test(text.trim())) context.rollbackOnly = true;
            return Promise.resolve({ rows: [], rowCount: 0 });
          }
          return context.client.query(text, ...args);
        },
        release() {},
      };
    },
  };
  const mapCollections = async (operation) => { if (!transactions.getStore()) return Promise.all(GRAPH_COLLECTIONS.map(operation)); const results = []; for (const collection of GRAPH_COLLECTIONS) results.push(await operation(collection)); return results; };
  await migrate(pool);
  await migrateAppMetrics(pool);

  const store = {
    kind: "postgres",
    ...postgresAppMetrics(pool),
    async close() { await rawPool.end(); },
    async transaction(key, callback) {
      if (transactions.getStore()) return callback(store);
      const client = await rawPool.connect();
      const context = { client, rollbackOnly: false };
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [String(key)]);
        const result = await transactions.run(context, () => callback(store));
        await client.query(context.rollbackOnly ? "rollback" : "commit");
        return result;
      } catch (error) { await client.query("rollback"); throw error; }
      finally { client.release(); }
    },
    async acquireRewardLock(key) {
      if (!transactions.getStore()) throw new Error("Reward lock requires a transaction");
      await pool.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
    },
    async ping() { await pool.query("select 1"); return true; },
    async getUserByEmail(email) { return mapUser((await pool.query("select * from users where email = $1", [email])).rows[0]); },
    async getUserById(id) { return mapUser((await pool.query("select * from users where id = $1", [id])).rows[0]); },
    async getUserForUpdate(id) { if (!transactions.getStore()) throw new Error("User lock requires a transaction"); return mapUser((await pool.query("select * from users where id=$1 for update", [id])).rows[0]); },
    async getOAuthIdentity(provider, subject) {
      return (await pool.query('select user_id as "userId",revocation,authoritative_email as "authoritativeEmail" from oauth_identities where provider=$1 and subject=$2', [provider, subject])).rows[0] || null;
    },
    async getUserOAuthIdentities(userId) {
      return (await pool.query('select provider,revocation,authoritative_email as "authoritativeEmail" from oauth_identities where user_id=$1', [userId])).rows;
    },
    async deleteUnverifiedGoogleIdentity(userId) {
      await pool.query("delete from oauth_identities where user_id=$1 and provider='google' and authoritative_email is null", [userId]);
    },
    async bindOAuthIdentity(provider, subject, userId, revocation, authoritativeEmail) {
      const result = await pool.query(`insert into oauth_identities(provider,subject,user_id,revocation,authoritative_email) values($1,$2,$3,$4,$5)
        on conflict(provider,subject) do update set revocation=coalesce(excluded.revocation,oauth_identities.revocation),authoritative_email=excluded.authoritative_email
        where oauth_identities.user_id=excluded.user_id`, [provider, subject, userId, revocation, authoritativeEmail]);
      if (!result.rowCount) throw new Error("Identity already linked");
    },
    async createUser(user) {
      const result = await pool.query("insert into users (id,email,name,password_hash,created_at,name_source,language) values ($1,$2,$3,$4,$5,$6,$7) on conflict (email) do nothing returning *", [user.id, user.email, user.name, user.passwordHash, user.createdAt, user.nameSource || null, user.language || null]);
      return mapUser(result.rows[0]);
    },
    async createSession(session) { await pool.query("insert into sessions (id,user_id,created_at,expires_at,provider) values ($1,$2,$3,$4,$5)", [session.id, session.userId, session.createdAt, session.expiresAt, session.provider || null]); return session; },
    async extendSession(id, expiresAt) { return (await pool.query("update sessions set expires_at=$2 where id=$1 and expires_at > now()", [id, expiresAt])).rowCount > 0; },
    async getSession(id) { return mapSession((await pool.query("select * from sessions where id = $1 and expires_at > now()", [id])).rows[0]); },
    async deleteUserSessions(userId, except = null) { await pool.query("delete from sessions where user_id=$1 and id is distinct from $2", [userId, except]); },
    async updateUserName(userId, name) { return (await pool.query("update users set name=$2, name_source='user' where id=$1", [userId, name])).rowCount > 0; },
    async updateUserPassword(userId, passwordHash) { return (await pool.query("update users set password_hash=$2 where id=$1", [userId, passwordHash])).rowCount > 0; },
    async updateUserLanguage(userId, language) { return (await pool.query("update users set language=$2 where id=$1", [userId, language])).rowCount > 0; },
    async leaveRelationship(userId) {
      const initial = await store.getRelationshipContext(userId); if (!initial) return null;
      return store.transaction(`relationship:${initial.relationship.id}`, async () => {
        const context = await store.getRelationshipContext(userId); if (!context) return null;
        const id = context.relationship.id;
        await pool.query("insert into relationship_former_members (relationship_id,user_id,role,joined_at) select relationship_id,user_id,role,joined_at from relationship_members where relationship_id=$1 on conflict do nothing", [id]);
        await pool.query("update relationships set status='ended',imessage_group_id=null,updated_at=now() where id=$1", [id]);
        await pool.query("update invitations set expires_at=now() where relationship_id=$1", [id]);
        await pool.query("delete from relationship_members where relationship_id=$1", [id]);
        for (const collection of ["privateAgentThreads", "memories", "checkins"]) {
          const table = graphTable(collection);
          await pool.query(`update ${table} set relationship_id=null,status='closed',version=version+1,data=data || jsonb_build_object('relationshipId',null,'previousRelationshipId',$1::text,'status','closed','aiAccessScope','none','version',version+1) where relationship_id=$1 and visibility='private'`, [id]);
        }
        return { relationshipId: id, memberIds: context.members.map((member) => member.userId) };
      });
    },
    async createPhoneLink(link) {
      // Links hold the raw number, so expired ones are purged as new ones are minted.
      await pool.query("delete from phone_links where expires_at <= $1", [link.createdAt]);
      await pool.query("insert into phone_links (code_hash,phone,created_at,expires_at) values ($1,$2,$3,$4)", [link.codeHash, link.phone, link.createdAt, link.expiresAt]);
    },
    async getPhoneLink(codeHash, now) { return (await pool.query("select phone from phone_links where code_hash=$1 and expires_at > $2", [codeHash, now])).rows[0]?.phone || null; },
    async bindPhone(userId, phone) {
      return store.transaction(`user:${userId}`, async () => {
        const ownedByOther = async () => { const owner = (await pool.query("select user_id from user_phones where phone=$1", [phone])).rows[0]?.user_id; return Boolean(owner) && owner !== userId; };
        if (await ownedByOther()) throw phoneTakenError();
        // Sendblue cannot remove anyone from a group, so a member's number leaving the account retires the couple's group.
        await pool.query("update relationships set imessage_group_id=null where imessage_group_id is not null and id=(select relationship_id from relationship_members where user_id=$1) and exists (select 1 from user_phones where user_id=$1 and phone<>$2)", [userId, phone]);
        await pool.query("delete from user_phones where user_id=$1 and phone<>$2", [userId, phone]);
        await pool.query("insert into user_phones (phone,user_id,created_at) values ($1,$2,now()) on conflict (phone) do nothing", [phone, userId]);
        if (await ownedByOther()) throw phoneTakenError();
        return phone;
      });
    },
    async consumePhoneLink(codeHash, userId, now) {
      return store.transaction(`user:${userId}`, async () => {
        const link = (await pool.query("select * from phone_links where code_hash=$1 for update", [codeHash])).rows[0];
        if (!link || new Date(link.expires_at).toISOString() <= now) return null;
        await store.bindPhone(userId, link.phone);
        await pool.query("delete from phone_links where code_hash=$1", [codeHash]);
        return link.phone;
      });
    },
    async unbindPhone(userId) {
      return store.transaction(`user:${userId}`, async () => {
        await pool.query("update relationships set imessage_group_id=null where imessage_group_id is not null and id=(select relationship_id from relationship_members where user_id=$1) and exists (select 1 from user_phones where user_id=$1)", [userId]);
        await pool.query("delete from user_phones where user_id=$1", [userId]);
      });
    },
    async getUserIdByPhone(phone) { return (await pool.query("select user_id from user_phones where phone=$1", [phone])).rows[0]?.user_id || null; },
    async getPhoneForUser(userId) { return (await pool.query("select phone from user_phones where user_id=$1", [userId])).rows[0]?.phone || null; },
    async getPrivacySnapshot(userId) {
      const rows = (await pool.query("select distinct r.* from relationships r where exists (select 1 from relationship_members m where m.relationship_id=r.id and m.user_id=$1) or exists (select 1 from relationship_former_members m where m.relationship_id=r.id and m.user_id=$1)", [userId])).rows;
      const ids = rows.map((row) => row.id);
      const graph = Object.fromEntries(await mapCollections(async (collection) => [collection, (await pool.query(`select * from ${graphTable(collection)} where relationship_id=any($1::text[]) or owner_user_id=$2`, [ids, userId])).rows.map(mapGraphRecord)]));
      const rooms = (await pool.query("select payload from rooms where relationship_id=any($1::text[])", [ids])).rows.map((row) => row.payload);
      const activity = await pool.query("select date::text from app_metric_activity where user_id=$1 order by date", [userId]);
      return { relationships: rows.map(mapRelationship), graph, rooms, phone: await store.getPhoneForUser(userId), appActivityDates: activity.rows.map((row) => row.date) };
    },
    async deletePrivateData(userId) {
      return store.transaction(`user:${userId}`, async () => {
        let deleted = (await pool.query("delete from app_metric_activity where user_id=$1", [userId])).rowCount;
        for (const collection of GRAPH_COLLECTIONS) {
          if (["accountSettings", "deliveryPreferences", "consentEvents", "pushSubscriptions", "deliveryJobs", "nativePushDevices", "purchases", "betaCodes", "referrals"].includes(collection)) continue;
          deleted += (await pool.query(`delete from ${graphTable(collection)} where owner_user_id=$1 and visibility in ('private','private_surprise')`, [userId])).rowCount;
        }
        // The streak's showed-up days (accountSettings "showedup:…") are this person's activity: they go with private data.
        deleted += (await pool.query(`delete from ${graphTable("accountSettings")} where owner_user_id=$1 and id like 'showedup:%'`, [userId])).rowCount;
        await pool.query("update rooms set payload=jsonb_set(payload,'{analysis,private}',(payload#>'{analysis,private}') - $1) where payload#>'{analysis,private}' ? $1", [userId]);
        return deleted;
      });
    },
    async deleteAccount(userId) {
      const context = await store.getRelationshipContext(userId);
      return store.transaction(context ? `relationship:${context.relationship.id}` : `user:${userId}`, async () => {
        await store.getUserForUpdate(userId);
        await pool.query("delete from oauth_identities where user_id=$1", [userId]);
        await store.leaveRelationship(userId); await store.deletePrivateData(userId); await store.deleteUserSessions(userId);
        await pool.query("delete from phone_links where phone=(select phone from user_phones where user_id=$1)", [userId]); await store.unbindPhone(userId);
        for (const collection of ["accountSettings", "deliveryPreferences", "pushSubscriptions", "deliveryJobs", "nativePushDevices", "purchases", "betaCodes"]) await pool.query(`delete from ${graphTable(collection)} where owner_user_id=$1`, [userId]);
        const snapshot = await store.getPrivacySnapshot(userId);
        for (const room of snapshot.rooms) {
          const participantIds = new Set((room.participants || []).filter((person) => person.userId === userId).map((person) => person.id));
          for (const person of room.participants || []) if (participantIds.has(person.id)) person.name = "Deleted user";
          room.messages = (room.messages || []).filter((message) => !participantIds.has(message.participantId));
          room.aiConversation = (room.aiConversation || []).filter((message) => message.userId !== userId && !participantIds.has(message.participantId));
          await pool.query("update rooms set payload=$2,updated_at=now() where code=$1", [room.code, room]);
        }
        return (await pool.query("update users set email=$2,name='Deleted user',password_hash='deleted' where id=$1", [userId, `${userId}@deleted.invalid`])).rowCount > 0;
      });
    },
    async deleteSession(id) { await pool.query("delete from sessions where id = $1", [id]); },
    async getRelationshipContext(userId) { return loadRelationshipContext(pool, userId); },
    // The couple's iMessage group is attached once, only to an active relationship that has none yet; leaving clears it.
    async bindRelationshipGroup(relationshipId, groupId) { return (await pool.query("update relationships set imessage_group_id=$2 where id=$1 and status='active' and imessage_group_id is null", [relationshipId, groupId])).rowCount === 1; },
    async createInvitation({ relationship, membership, invitation }) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        if ((await client.query("select 1 from relationship_members where user_id = $1", [membership.userId])).rowCount) { await client.query("rollback"); return null; }
        await client.query("insert into relationships (id,status,created_at,updated_at) values ($1,$2,$3,$4)", [relationship.id, relationship.status, relationship.createdAt, relationship.updatedAt]);
        await client.query("insert into relationship_members (relationship_id,user_id,role,joined_at) values ($1,$2,$3,$4)", [membership.relationshipId, membership.userId, membership.role, membership.joinedAt]);
        await client.query("insert into invitations (code,relationship_id,created_by_user_id,created_at,expires_at,prepared) values ($1,$2,$3,$4,$5,$6)", [invitation.code, invitation.relationshipId, invitation.createdByUserId, invitation.createdAt, invitation.expiresAt, invitation.prepared === true]);
        await client.query("commit");
        return loadRelationshipContext(pool, membership.userId);
      } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
    },
    async getInvitation(code) { return mapInvitation((await pool.query("select * from invitations where code = $1", [code])).rows[0]); },
    // A fresh invite for a space that is still waiting for the partner (the first one expired).
    async renewInvitation(invitation) {
      const inserted = await pool.query("insert into invitations (code,relationship_id,created_by_user_id,created_at,expires_at,prepared) select $1,$2,$3,$4,$5,$6 where exists (select 1 from relationships r join relationship_members m on m.relationship_id=r.id where r.id=$2 and r.status='pending' and m.user_id=$3)", [invitation.code, invitation.relationshipId, invitation.createdByUserId, invitation.createdAt, invitation.expiresAt, invitation.prepared === true]);
      return inserted.rowCount ? loadRelationshipContext(pool, invitation.createdByUserId) : null;
    },
    // Only the first time the link is opened is kept: the inviter sees it, and the partner-join report counts it.
    async markInvitationOpened(code, openedAt) { await pool.query("update invitations set opened_at=$2 where code=$1 and opened_at is null and accepted_at is null and cancelled_at is null and expires_at>$2", [code, openedAt]); },
    async markInvitationAction(code, action, at) {
      if (action === "decline") { await pool.query("update invitations set cancelled_at=coalesce(cancelled_at,$2), declined_at=coalesce(declined_at,$2) where code=$1", [code, at]); return; }
      const column = action === "sent" ? "sent_at" : "cancelled_at";
      await pool.query(`update invitations set ${column}=$2 where code=$1 and ${column} is null`, [code, at]);
    },
    async listInvitationsForJob() { return (await pool.query("select * from invitations order by created_at")).rows.map(mapInvitation); },
    async acceptInvitation(code, userId, acceptedAt) {
      const initial = await store.getInvitation(code); if (!initial) return null;
      return store.transaction(`relationship:${initial.relationshipId}`, async () => {
        // Serializes accept with create/renew/cancel and with two cross-invites, in the same order on both paths.
        for (const id of [...new Set([userId, initial.createdByUserId])].sort()) await store.getUserForUpdate(id);
        const invitation = mapInvitation((await pool.query("select * from invitations where code=$1 for update", [code])).rows[0]);
        if (invitationStatus(invitation) !== "open" || invitation.createdByUserId === userId) return null;
        if (!currentInvitation(await loadRelationshipContext(pool, invitation.createdByUserId), code)) return null;
        // Someone who made an invite of their own and then accepts their partner's: their solo, still-pending space ends
        // and they join. Their own private records come along, still private; anything else stays with the ended space.
        const own = (await pool.query("select m.relationship_id, r.status, (select count(*) from relationship_members o where o.relationship_id=m.relationship_id)::int as members from relationship_members m join relationships r on r.id=m.relationship_id where m.user_id=$1", [userId])).rows[0];
        if (own) {
          if (own.status !== "pending" || own.members !== 1) return null;
          const solo = own.relationship_id;
          await pool.query("insert into relationship_former_members (relationship_id,user_id,role,joined_at) select relationship_id,user_id,role,joined_at from relationship_members where relationship_id=$1 on conflict do nothing", [solo]);
          await pool.query("update relationships set status='ended',updated_at=$2 where id=$1", [solo, acceptedAt]);
          await pool.query("update invitations set expires_at=$2 where relationship_id=$1 and accepted_at is null", [solo, acceptedAt]);
          await pool.query("delete from relationship_members where relationship_id=$1", [solo]);
          for (const collection of GRAPH_COLLECTIONS) await pool.query(`update ${graphTable(collection)} set relationship_id=$2,data=data || jsonb_build_object('relationshipId',$2::text) where relationship_id=$1 and owner_user_id=$3 and visibility in ('private','private_surprise')`, [solo, invitation.relationshipId, userId]);
        }
        await pool.query("insert into relationship_members (relationship_id,user_id,role,joined_at) values ($1,$2,'B',$3)", [invitation.relationshipId,userId,acceptedAt]);
        await pool.query("update invitations set accepted_at=$2,accepted_by_user_id=$3 where code=$1", [code,acceptedAt,userId]);
        const changed = await pool.query("update relationships set status='active',updated_at=$2 where id=$1 and status='pending'", [invitation.relationshipId,acceptedAt]);
        if (changed.rowCount !== 1) throw new Error("Relationship changed during invitation acceptance");
        return loadRelationshipContext(pool,userId);
      });
    },
    async createRoom(room) { await pool.query("insert into rooms (code,relationship_id,status,payload,created_at,updated_at) values ($1,$2,$3,$4,$5,$6)", [room.code, room.relationshipId, room.status, room, room.createdAt, room.updatedAt]); return structuredClone(room); },
    async getRoomByCode(code) { return (await pool.query("select payload from rooms where code=$1", [code])).rows[0]?.payload || null; },
    async getRoomForUser(code, userId) {
      const result = await pool.query("select r.payload from rooms r join relationship_members m on m.relationship_id=r.relationship_id where r.code=$1 and m.user_id=$2", [code, userId]);
      return result.rows[0]?.payload || null;
    },
    async updateRoomForUser(code, userId, updater) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await client.query("select r.payload from rooms r join relationship_members m on m.relationship_id=r.relationship_id where r.code=$1 and m.user_id=$2 for update of r", [code, userId]);
        if (!result.rowCount) { await client.query("rollback"); return null; }
        const room = result.rows[0].payload;
        await updater(room);
        room.updatedAt = new Date().toISOString();
        await client.query("update rooms set status=$2,payload=$3,updated_at=$4 where code=$1", [code, room.status, room, room.updatedAt]);
        await client.query("commit");
        return room;
      } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
    },
    async listRoomsForUser(userId, status = null) {
      const values = [userId];
      let filter = "";
      if (status) { values.push(status); filter = " and r.status=$2"; }
      const result = await pool.query(`select r.payload from rooms r join relationship_members m on m.relationship_id=r.relationship_id where m.user_id=$1${filter} order by r.updated_at desc`, values);
      return result.rows.map((row) => row.payload);
    },
    async createDemoRoom(room) {
      await pool.query("insert into demo_rooms (code,status,payload,expires_at,created_at,updated_at) values ($1,$2,$3,$4,$5,$6)", [room.code, room.status, room, room.expiresAt, room.createdAt, room.updatedAt]);
      return structuredClone(room);
    },
    async createDemoReplyReport(report) { await pool.query("insert into demo_reply_reports (id, created_at, data) values ($1,$2,$3) on conflict (id) do nothing", [report.id, report.createdAt, report]); },
    async getDemoRoom(code) { return (await pool.query("select payload from demo_rooms where code=$1", [code])).rows[0]?.payload || null; },
    async updateDemoRoom(code, updater) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await client.query("select payload from demo_rooms where code=$1 for update", [code]);
        if (!result.rowCount) { await client.query("rollback"); return null; }
        const room = result.rows[0].payload;
        await updater(room);
        room.updatedAt = new Date().toISOString();
        await client.query("update demo_rooms set status=$2,payload=$3,expires_at=$4,updated_at=$5 where code=$1", [code, room.status, room, room.expiresAt, room.updatedAt]);
        await client.query("commit");
        return room;
      } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
    },
    async deleteExpiredDemoRooms(now) { await pool.query("delete from demo_rooms where expires_at <= $1", [now]); },
    async finalizeDemoRoom(demoCode, { relationship, memberships, room, convertedAt }) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const demoResult = await client.query("select payload from demo_rooms where code=$1 for update", [demoCode]);
        if (!demoResult.rowCount || demoResult.rows[0].payload.status !== "active") { await client.query("rollback"); return null; }
        const userIds = memberships.map((membership) => membership.userId);
        if ((await client.query("select 1 from relationship_members where user_id = any($1::text[]) limit 1", [userIds])).rowCount) { await client.query("rollback"); return null; }
        await client.query("insert into relationships (id,status,created_at,updated_at) values ($1,$2,$3,$4)", [relationship.id, relationship.status, relationship.createdAt, relationship.updatedAt]);
        for (const membership of memberships) await client.query("insert into relationship_members (relationship_id,user_id,role,joined_at) values ($1,$2,$3,$4)", [membership.relationshipId, membership.userId, membership.role, membership.joinedAt]);
        await client.query("insert into rooms (code,relationship_id,status,payload,created_at,updated_at) values ($1,$2,$3,$4,$5,$6)", [room.code, room.relationshipId, room.status, room, room.createdAt, room.updatedAt]);
        const demo = demoResult.rows[0].payload;
        demo.status = "converted";
        demo.convertedAt = convertedAt;
        demo.convertedRoomCode = room.code;
        demo.updatedAt = convertedAt;
        await client.query("update demo_rooms set status=$2,payload=$3,updated_at=$4 where code=$1", [demoCode, demo.status, demo, demo.updatedAt]);
        await client.query("commit");
        return { demoRoom: demo, room };
      } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
    },
    async createRelationshipRecord(collection, record) {
      assertRecordScope(collection, record);
      const table = graphTable(collection);
      const result = await pool.query(`insert into ${table} (id,relationship_id,created_by_user_id,owner_user_id,visibility,status,version,due_at,review_at,expires_at,data,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`, graphValues(record));
      return mapGraphRecord(result.rows[0]);
    },
    async getRelationshipRecordForUser(collection, id, userId) {
      const table = graphTable(collection);
      const result = await pool.query(`select r.* from ${table} r where r.id=$1 and ${recordScopeSql(collection, "$2")}`, [id, userId]);
      return mapGraphRecord(result.rows[0]);
    },
    async listRelationshipRecordsForUser(collection, userId) {
      const table = graphTable(collection);
      const result = await pool.query(`select r.* from ${table} r where ${recordScopeSql(collection, "$1")} order by r.created_at desc`, [userId]);
      return result.rows.map(mapGraphRecord);
    },
    async updateRelationshipRecordForUser(collection, id, userId, updater) {
      const table = graphTable(collection);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await client.query(`select r.* from ${table} r where r.id=$1 and ${recordScopeSql(collection, "$2")} for update of r`, [id, userId]);
        if (!result.rowCount) { await client.query("rollback"); return null; }
        const record = mapGraphRecord(result.rows[0]);
        await updater(record);
        assertRecordScope(collection, record);
        record.updatedAt = new Date().toISOString();
        const updated = await client.query(`update ${table} set owner_user_id=$2,visibility=$3,status=$4,version=$5,due_at=$6,review_at=$7,expires_at=$8,data=$9,updated_at=$10,relationship_id=$11 where id=$1 returning *`, [record.id, record.ownerUserId, record.visibility, record.status, record.version, record.dueAt || null, record.reviewAt || null, record.expiresAt || null, record, record.updatedAt, record.relationshipId]);
        await client.query("commit");
        return mapGraphRecord(updated.rows[0]);
      } catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
    },
    async deleteRelationshipRecordForUser(collection, id, userId) {
      const table = graphTable(collection);
      const result = await pool.query(`delete from ${table} r where r.id=$1 and r.owner_user_id=$2 and ${recordScopeSql(collection, "$2")}`, [id, userId]);
      return result.rowCount > 0;
    },
    async getReferralById(id) {
      return mapGraphRecord((await pool.query("select * from referrals where id=$1", [id])).rows[0]);
    },
    async getReferralByCode(code) {
      return mapGraphRecord((await pool.query("select * from referrals where data->>'kind'='profile' and data->>'code'=$1", [code])).rows[0]);
    },
    async listReferralClaims(inviterId) {
      return (await pool.query("select * from referrals where data->>'kind'='claim' and data->>'inviterId'=$1 order by created_at", [inviterId])).rows.map(mapGraphRecord);
    },
    async listReferralAiCalls(userId, from, to) {
      const rows = await pool.query(`select id, owner_user_id as "ownerUserId", data->>'at' as at,
        data->>'spaceId' as "spaceId", data->>'feature' as feature, data->>'provider' as provider, data->>'outcome' as outcome
        from ai_usage where owner_user_id=$1 and data->>'kind'='ai_ledger' and data->>'at'>=$2 and data->>'at'<$3`, [userId, from, to]);
      return rows.rows;
    },
    async listFeedbackRewardDependents(id) {
      return (await pool.query(`select id, owner_user_id as "ownerUserId" from product_feedback where
        coalesce(data->>'rewardClusterId',data->>'duplicateOf')=$1 and data->>'kind'='bug'
        and status in ('shipped','duplicate','fixed') and data->>'feedbackReward' is null`, [id])).rows;
    },
    async getFeedbackForInbox(id) {
      return mapGraphRecord((await pool.query("select * from product_feedback where id=$1", [id])).rows[0]);
    },
    async countUnreadFeedback(userId) {
      return Number((await pool.query("select count(*) from product_feedback where owner_user_id=$1 and data->>'unread'='true'", [userId])).rows[0].count);
    },
    async listFeedbackForInbox({ since, after, statuses, limit }) {
      // The JSON cursor exposes milliseconds; compare exactly that key for DB-generated microsecond timestamps too.
      const result = await pool.query("select * from product_feedback where (date_trunc(\'milliseconds\',updated_at),id)>($1::timestamptz,$2::text) and ($3::text[] is null or status=any($3)) order by date_trunc(\'milliseconds\',updated_at),id limit $4", [since, after, statuses, limit]);
      return result.rows.map(mapGraphRecord);
    },
    async listRelationshipsForJob() { return (await pool.query("select * from relationships")).rows.map(mapRelationship); },
    async listRecordsForJob(collection) {
      return (await pool.query(`select * from ${graphTable(collection)} order by created_at`)).rows.map(mapGraphRecord);
    },
    async listFaceCallsForJob({ relationshipId, now }) {
      const result = relationshipId
        ? await pool.query("select * from face_to_face_calls where relationship_id=$1 and status in ('ringing','active')", [relationshipId])
        : await pool.query(`select * from face_to_face_calls where
          (status='ringing' and (data->>'ringUntil')::bigint <= $1)
          or (status='active' and (data->>'deadline')::bigint <= $1)
          or (data->>'purgedAt' is null and data->>'deleteAt' is not null and (data->>'deleteAt')::bigint <= $1)
          order by created_at limit 100`, [now]);
      return result.rows.map(mapGraphRecord);
    },
    async updatePurgedFaceCall(id, relationshipId, now) {
      const at = new Date(now).toISOString();
      const call = mapGraphRecord((await pool.query(`update face_to_face_calls set version=version+1,updated_at=$4,
        data=data || jsonb_build_object('rows','[]'::jsonb,'summary',null,'purgedAt',$3::bigint)
        where id=$1 and relationship_id=$2 and data->>'purgedAt' is null and (data->>'deleteAt')::bigint <= $3 returning *`, [id, relationshipId, now, at])).rows[0]);
      if (!call) return null;
      const memory = mapGraphRecord((await pool.query(`update relationship_memories set updated_at=$3::text::timestamptz,
        data=(data-'evidence') || jsonb_build_object('text','','deletedAt',$3::text) where id=$1 and relationship_id=$2 returning *`, [`face-history:${id}`, relationshipId, at])).rows[0]);
      return { call, memory };
    },
    async relationshipSnapshotForUser(userId) {
      // Usage events and AI call counters are metering rows; keeping them out of every snapshot stops hot paths from loading them.
      const entries = (await mapCollections(async (collection) => METERING.has(collection) || ON_DEMAND.has(collection) ? null : [collection, await store.listRelationshipRecordsForUser(collection, userId)])).filter(Boolean);
      return Object.fromEntries(entries);
    },
  };
  return store;
}

async function loadRelationshipContext(client, userId) {
  const membershipResult = await client.query("select * from relationship_members where user_id=$1", [userId]);
  if (!membershipResult.rowCount) return null;
  const membership = mapMembership(membershipResult.rows[0]);
  const relationship = mapRelationship((await client.query("select * from relationships where id=$1", [membership.relationshipId])).rows[0]);
  const members = (await client.query("select m.*,u.email,u.name,u.created_at as user_created_at from relationship_members m join users u on u.id=m.user_id where m.relationship_id=$1 order by m.role", [membership.relationshipId])).rows.map((row) => ({ ...mapMembership(row), user: { id: row.user_id, email: row.email, name: row.name, createdAt: iso(row.user_created_at) } }));
  const invitation = mapInvitation((await client.query("select * from invitations where relationship_id=$1 and accepted_at is null order by created_at desc, cancelled_at nulls first limit 1", [membership.relationshipId])).rows[0]);
  return { relationship, membership, members, invitation };
}

async function migrate(pool) {
  await pool.query(`
    create table if not exists users (id text primary key, email text not null unique, name text not null, password_hash text not null, created_at timestamptz not null);
    create table if not exists oauth_identities (
      provider text not null, subject text not null, user_id text not null references users(id) on delete cascade,
      revocation text, authoritative_email text, primary key(provider,subject), unique(user_id,provider)
    );
    create table if not exists sessions (id text primary key, user_id text not null references users(id) on delete cascade, created_at timestamptz not null, expires_at timestamptz not null);
    alter table sessions add column if not exists provider text;
    create index if not exists sessions_expiry_idx on sessions(expires_at);
    create table if not exists relationships (id text primary key, status text not null check (status in ('pending','active')), created_at timestamptz not null, updated_at timestamptz not null);
    create table if not exists relationship_members (relationship_id text not null references relationships(id) on delete cascade, user_id text primary key references users(id) on delete cascade, role text not null check (role in ('A','B')), joined_at timestamptz not null, unique(relationship_id,role));
    create table if not exists invitations (code text primary key, relationship_id text not null references relationships(id) on delete cascade, created_by_user_id text not null references users(id), created_at timestamptz not null, expires_at timestamptz not null, accepted_at timestamptz, accepted_by_user_id text references users(id));
    create table if not exists rooms (code text primary key, relationship_id text not null references relationships(id) on delete cascade, status text not null, payload jsonb not null, created_at timestamptz not null, updated_at timestamptz not null);
    create index if not exists rooms_relationship_status_idx on rooms(relationship_id,status,updated_at desc);
    create table if not exists demo_reply_reports (id text primary key, created_at timestamptz not null, data jsonb not null);
    create table if not exists demo_rooms (code text primary key, status text not null, payload jsonb not null, expires_at timestamptz not null, created_at timestamptz not null, updated_at timestamptz not null);
    create index if not exists demo_rooms_expiry_idx on demo_rooms(expires_at);
  `);
  await pool.query(`
    alter table relationships drop constraint if exists relationships_status_check;
    alter table relationships add constraint relationships_status_check check(status in ('pending','active','ended'));
    create table if not exists relationship_former_members (
      relationship_id text not null references relationships(id), user_id text not null references users(id),
      role text not null, joined_at timestamptz not null, primary key(relationship_id,user_id)
    );
  `);
  await pool.query(`
    create table if not exists user_phones (phone text primary key, user_id text not null unique references users(id) on delete cascade, created_at timestamptz not null);
    alter table users add column if not exists language text;
    alter table users add column if not exists name_source text;
    update users set name='', name_source='fallback' where name='我' and (name_source is null or name_source='fallback');
    alter table relationships add column if not exists imessage_group_id text;
    alter table invitations add column if not exists opened_at timestamptz;
    alter table invitations add column if not exists sent_at timestamptz;
    alter table invitations add column if not exists cancelled_at timestamptz;
    alter table invitations add column if not exists declined_at timestamptz;
    alter table invitations add column if not exists prepared boolean not null default false;
    create index if not exists invitations_current_idx on invitations(relationship_id,created_at desc) where accepted_at is null;
    create table if not exists phone_links (code_hash text primary key, phone text not null, created_at timestamptz not null, expires_at timestamptz not null);
  `);
  for (const table of Object.values(GRAPH_TABLES)) {
    await pool.query(`
      create table if not exists ${table} (
        id text primary key,
        relationship_id text not null references relationships(id) on delete cascade,
        created_by_user_id text not null references users(id),
        owner_user_id text not null references users(id),
        visibility text not null,
        status text not null,
        version integer not null default 1,
        due_at timestamptz,
        review_at timestamptz,
        expires_at timestamptz,
        data jsonb not null,
        created_at timestamptz not null,
        updated_at timestamptz not null
      );
      ${PERSONAL_COLLECTIONS.has(Object.keys(GRAPH_TABLES).find((key) => GRAPH_TABLES[key] === table)) ? `alter table ${table} alter column relationship_id drop not null;` : ""}
      create index if not exists ${table}_relationship_status_idx on ${table}(relationship_id,status,created_at desc);
      create index if not exists ${table}_owner_idx on ${table}(owner_user_id,created_at desc);
      create index if not exists ${table}_due_idx on ${table}(due_at) where due_at is not null;
      create index if not exists ${table}_review_idx on ${table}(review_at) where review_at is not null;
      create index if not exists ${table}_expiry_idx on ${table}(expires_at) where expires_at is not null;
    `);
  }
  await pool.query(`
    create index if not exists product_feedback_reward_cluster_idx on product_feedback ((coalesce(data->>'rewardClusterId',data->>'duplicateOf')))
      where data->>'kind'='bug' and data->>'feedbackReward' is null and status in ('shipped','duplicate','fixed');
    create unique index if not exists referrals_code_idx on referrals ((data->>'code')) where data->>'kind'='profile';
    create index if not exists referrals_inviter_idx on referrals ((data->>'inviterId')) where data->>'kind'='claim';
    create index if not exists face_call_rings_due_idx on face_to_face_calls (((data->>'ringUntil')::bigint)) where status='ringing';
    create index if not exists face_call_deadlines_idx on face_to_face_calls (((data->>'deadline')::bigint)) where status='active';
    create index if not exists face_call_purges_due_idx on face_to_face_calls (((data->>'deleteAt')::bigint))
      where data->>'purgedAt' is null and data->>'deleteAt' is not null;
  `);
}

function recordScopeSql(collection, userParameter) {
  const membership = `exists (select 1 from relationship_members m where m.relationship_id=r.relationship_id and m.user_id=${userParameter})`;
  return PERSONAL_COLLECTIONS.has(collection)
    ? `(${membership} or (r.relationship_id is null and r.visibility='private' and r.owner_user_id=${userParameter}))`
    : membership;
}

function graphTable(collection) {
  const table = GRAPH_TABLES[collection];
  if (!table) throw new Error(`Unsupported relationship collection: ${collection}`);
  return table;
}

function graphValues(record) {
  return [record.id, record.relationshipId, record.createdByUserId, record.ownerUserId, record.visibility, record.status, record.version, record.dueAt || null, record.reviewAt || null, record.expiresAt || null, record, record.createdAt, record.updatedAt];
}

function mapGraphRecord(row) {
  if (!row) return null;
  return { ...row.data, id: row.id, relationshipId: row.relationship_id, createdByUserId: row.created_by_user_id, ownerUserId: row.owner_user_id, visibility: row.visibility, status: row.status, version: row.version, dueAt: iso(row.due_at) || row.data?.dueAt || null, reviewAt: iso(row.review_at) || row.data?.reviewAt || null, expiresAt: iso(row.expires_at) || row.data?.expiresAt || null, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
}

const iso = (value) => value ? new Date(value).toISOString() : null;
const mapUser = (row) => row ? { id: row.id, email: row.email, name: row.name, passwordHash: row.password_hash, language: row.language || null, nameSource: row.name_source || null, createdAt: iso(row.created_at) } : null;
const mapSession = (row) => row ? { id: row.id, userId: row.user_id, createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), ...(row.provider ? { provider: row.provider } : {}) } : null;
const mapRelationship = (row) => row ? { id: row.id, status: row.status, imessageGroupId: row.imessage_group_id || null, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) } : null;
const mapMembership = (row) => row ? { relationshipId: row.relationship_id, userId: row.user_id, role: row.role, joinedAt: iso(row.joined_at) } : null;
const mapInvitation = (row) => row ? { code: row.code, relationshipId: row.relationship_id, createdByUserId: row.created_by_user_id, createdAt: iso(row.created_at), prepared: row.prepared, expiresAt: iso(row.expires_at), openedAt: iso(row.opened_at), sentAt: iso(row.sent_at), cancelledAt: iso(row.cancelled_at), declinedAt: iso(row.declined_at), acceptedAt: iso(row.accepted_at), acceptedByUserId: row.accepted_by_user_id || null } : null;
