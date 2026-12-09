import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-cache, no-store, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

function jsonNoCache(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: NO_CACHE_HEADERS });
}

async function deleteFriendByUsername(userId: string, username: string) {
  try {
    const { rows: users } = await pool.query(
      'SELECT user_id FROM "user" WHERE username = $1',
      [username],
    );
    const friend = users[0];
    if (!friend) {
      return jsonNoCache({ error: "Friend not found" }, 404);
    }

    const friendId = friend.user_id;
    const { rowCount: count1 } = await pool.query(
      'DELETE FROM friend WHERE "userId" = $1 AND "friendId" = $2',
      [userId, friendId],
    );
    const { rowCount: count2 } = await pool.query(
      'DELETE FROM friend WHERE "userId" = $1 AND "friendId" = $2',
      [friendId, userId],
    );

    if (count1 === 0 && count2 === 0) {
      return jsonNoCache({ error: "Friend relationship not found" }, 404);
    }

    return jsonNoCache({ message: "Friend deleted successfully" }, 200);
  } catch (error) {
    console.error("PG delete error:", error);
    return jsonNoCache({ error: "Failed to delete friend" }, 500);
  }
}

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows: friend1 } = await pool.query(
          'SELECT "friendId", relationship FROM friend WHERE status = $1 AND "userId" = $2',
          ["accepted", userId],
        );
        const { rows: friend2 } = await pool.query(
          'SELECT "userId", relationship FROM friend WHERE status = $1 AND "friendId" = $2',
          ["accepted", userId],
        );

        const allFriendIds = [
          ...friend1.map((row) => row.friendId),
          ...friend2.map((row) => row.userId),
        ];

        if (allFriendIds.length === 0) {
          return jsonNoCache([], 200);
        }

        const { rows: users } = await pool.query(
          'SELECT user_id, username, name FROM "user" WHERE user_id = ANY($1::uuid[])',
          [allFriendIds],
        );

        const result = users.map((user) => {
          const f1 = friend1.find((f) => f.friendId === user.user_id);
          const f2 = friend2.find((f) => f.userId === user.user_id);
          const relationship =
            f1?.relationship || f2?.relationship || "friend";
          return {
            username: user.username,
            name: user.name,
            friend: [
              {
                status: "accepted",
                relationship,
              },
            ],
          };
        });

        return jsonNoCache(result, 200);
      } catch (error) {
        console.error("PG error:", error);
        return jsonNoCache({ error: "Failed to fetch friends" }, 500);
      }
    }

    if (route === "for-goals") {
      try {
        const { rows: friend1 } = await pool.query(
          'SELECT "friendId" FROM friend WHERE status = $1 AND "userId" = $2',
          ["accepted", userId],
        );
        const { rows: friend2 } = await pool.query(
          'SELECT "userId" FROM friend WHERE status = $1 AND "friendId" = $2',
          ["accepted", userId],
        );

        const allFriendIds = [
          ...friend1.map((row) => row.friendId),
          ...friend2.map((row) => row.userId),
        ];

        if (allFriendIds.length === 0) {
          return jsonNoCache([], 200);
        }

        const { rows: users } = await pool.query(
          'SELECT user_id, username, name FROM "user" WHERE user_id = ANY($1::uuid[])',
          [allFriendIds],
        );

        return jsonNoCache(users, 200);
      } catch (error) {
        console.error("Error in getFriendsForGoals:", error);
        return jsonNoCache({ error: "Failed to fetch friends" }, 500);
      }
    }

    if (route === "requests") {
      const toAccept =
        request.nextUrl.searchParams.get("toAccept") === "true";

      try {
        if (toAccept) {
          const { rows: friendRequests } = await pool.query(
            'SELECT relationship, "userId" FROM friend WHERE "friendId" = $1 AND status = $2',
            [userId, "pending"],
          );

          if (friendRequests.length === 0) {
            return jsonNoCache([], 200);
          }

          const senderIds = friendRequests.map((r) => r.userId);
          const { rows: senders } = await pool.query(
            'SELECT user_id, username, name FROM "user" WHERE user_id = ANY($1::uuid[])',
            [senderIds],
          );

          const result = friendRequests
            .map((friendReq) => {
              const sender = senders.find(
                (s) => s.user_id === friendReq.userId,
              );
              return {
                relationship: friendReq.relationship,
                user: sender || null,
              };
            })
            .filter((item) => item.user !== null);

          return jsonNoCache(result, 200);
        } else {
          const { rows: friendRequests } = await pool.query(
            'SELECT relationship, "friendId" FROM friend WHERE "userId" = $1 AND status = $2',
            [userId, "pending"],
          );

          if (friendRequests.length === 0) {
            return jsonNoCache([], 200);
          }

          const receiverIds = friendRequests.map((r) => r.friendId);
          const { rows: receivers } = await pool.query(
            'SELECT user_id, username, name FROM "user" WHERE user_id = ANY($1::uuid[])',
            [receiverIds],
          );

          const result = friendRequests
            .map((friendReq) => {
              const receiver = receivers.find(
                (r) => r.user_id === friendReq.friendId,
              );
              return {
                relationship: friendReq.relationship,
                user: receiver || null,
              };
            })
            .filter((item) => item.user !== null);

          return jsonNoCache(result, 200);
        }
      } catch (error) {
        console.error("PG error in getAllFriendsRequests:", error);
        return jsonNoCache({ error: "Failed to fetch friend requests" }, 500);
      }
    }

    return jsonNoCache({ error: "Not found" }, 404);
  });
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    const body = await request.json().catch(() => ({}));

    if (route === "send") {
      try {
        const { rows: users } = await pool.query(
          'SELECT user_id FROM "user" WHERE username = $1',
          [body.username],
        );
        const user = users[0];
        if (!user) {
          return jsonNoCache({ error: "User not found" }, 404);
        }

        const { rows: insertedData } = await pool.query(
          'INSERT INTO friend ("userId", "friendId", relationship, status) VALUES ($1, $2, $3, $4) RETURNING *',
          [userId, user.user_id, body.relationship || "friend", "pending"],
        );

        return jsonNoCache(
          { message: "Friend Request Sent", data: insertedData },
          201,
        );
      } catch (error) {
        console.error("PG error in sendFriendRequest:", error);
        return jsonNoCache({ error: "Failed to send friend request" }, 500);
      }
    }

    if (route === "accept") {
      try {
        const { rows: users } = await pool.query(
          'SELECT user_id FROM "user" WHERE username = $1',
          [body.username],
        );
        const sender = users[0];
        if (!sender) {
          return jsonNoCache({ error: "User not found" }, 404);
        }

        const { rowCount } = await pool.query(
          'UPDATE friend SET status = $1 WHERE "userId" = $2 AND "friendId" = $3 AND status = $4',
          ["accepted", sender.user_id, userId, "pending"],
        );
        if (rowCount === 0) {
          return jsonNoCache({ error: "Friend request not found" }, 404);
        }

        return jsonNoCache(
          { message: "Friend request accepted", data: [{ status: "accepted" }] },
          200,
        );
      } catch (error) {
        console.error("PG update error:", error);
        return jsonNoCache({ error: "Failed to accept friend request" }, 500);
      }
    }

    if (route === "reject" || route === "delete") {
      return deleteFriendByUsername(userId, body.username);
    }

    if (route === "cancel") {
      try {
        const { rows: users } = await pool.query(
          'SELECT user_id FROM "user" WHERE username = $1',
          [body.username],
        );
        const friend = users[0];
        if (!friend) {
          return jsonNoCache({ error: "User not found" }, 404);
        }

        const { rowCount } = await pool.query(
          'DELETE FROM friend WHERE "userId" = $1 AND "friendId" = $2 AND status = $3',
          [userId, friend.user_id, "pending"],
        );
        if (rowCount === 0) {
          return jsonNoCache({ error: "Friend request not found" }, 404);
        }

        return jsonNoCache(
          { message: "Friend request cancelled successfully" },
          200,
        );
      } catch (error) {
        console.error("PG delete error:", error);
        return jsonNoCache({ error: "Failed to cancel friend request" }, 500);
      }
    }

    return jsonNoCache({ error: "Not found" }, 404);
  });
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "delete") {
      const body = await request.json().catch(() => ({}));
      return deleteFriendByUsername(userId, body.username);
    }
    return jsonNoCache({ error: "Not found" }, 404);
  });
}
