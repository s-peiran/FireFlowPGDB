import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

const ALLOWED_PARTICIPANT_COLUMNS: Record<string, string> = {
  role: "role",
  allocated_amount: "allocated_amount",
};

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows } = await pool.query(
          `SELECT gp.*
           FROM goal_participant gp
           WHERE gp.goal_id IN (
             SELECT goal_id FROM goal_participant WHERE user_id = $1
             UNION
             SELECT goal_id FROM goal WHERE user_id = $1
           )`,
          [userId],
        );
        return NextResponse.json(rows, { status: 200 });
      } catch (error) {
        console.error("Error fetching goal participants:", error);
        return NextResponse.json(
          { error: "Failed to fetch goals" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "create") {
      const body = await request.json().catch(() => ({}));
      const { goal_id, role = "collaborator", allocated_amount = 0 } = body;

      try {
        const { rows: ownedRows } = await pool.query(
          "SELECT goal_id FROM goal WHERE goal_id = $1 AND user_id = $2",
          [goal_id, userId],
        );
        if (ownedRows.length === 0) {
          return NextResponse.json(
            { error: "Only the goal owner can add participants directly" },
            { status: 403 },
          );
        }

        const { rows } = await pool.query(
          "INSERT INTO goal_participant (goal_id, user_id, role, allocated_amount) VALUES ($1, $2, $3, $4) RETURNING *",
          [goal_id, userId, role, Number(allocated_amount) || 0],
        );
        return NextResponse.json(
          { message: "Goal participant created", data: rows[0] },
          { status: 201 },
        );
      } catch (error) {
        console.error("PG insert error:", error);
        return NextResponse.json(
          { error: "Failed to create goal participant" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;

  return withApiAuth(request, async ({ userId }) => {
    if (slug.length === 2 && slug[0] === "update") {
      const body = await request.json().catch(() => ({}));
      const { goal_id, ...updateFields } = body;

      try {
        const updates: string[] = [];
        const values: unknown[] = [];
        let i = 1;
        for (const [key, value] of Object.entries(updateFields)) {
          const col = ALLOWED_PARTICIPANT_COLUMNS[key];
          if (!col) continue;
          updates.push(`${col} = $${i}`);
          values.push(value);
          i++;
        }

        if (updates.length === 0) {
          return NextResponse.json(
            { error: "No valid fields to update" },
            { status: 400 },
          );
        }

        values.push(goal_id ?? parseInt(slug[1], 10), userId);
        const { rowCount } = await pool.query(
          `UPDATE goal_participant SET ${updates.join(", ")} WHERE goal_id = $${i} AND user_id = $${i + 1}`,
          values,
        );

        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Goal participant not found" },
            { status: 404 },
          );
        }

        return NextResponse.json(
          { message: "Goal participant updated" },
          { status: 200 },
        );
      } catch (error) {
        console.error("PG update error:", error);
        return NextResponse.json(
          { error: "Failed to update goal participant" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;

  return withApiAuth(request, async ({ userId }) => {
    if (slug.length === 2 && slug[0] === "delete") {
      const body = await request.json().catch(() => ({}));
      const goalId = body.goal_id ?? parseInt(slug[1], 10);

      try {
        const { rowCount } = await pool.query(
          "DELETE FROM goal_participant WHERE goal_id = $1 AND user_id = $2",
          [goalId, userId],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Goal participant not found" },
            { status: 404 },
          );
        }
        return NextResponse.json(
          { message: "Goal participant deleted" },
          { status: 200 },
        );
      } catch (error) {
        console.error("PG delete error:", error);
        return NextResponse.json(
          { error: "Failed to delete goal participant" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
