import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

const ALLOWED_GOAL_COLUMNS: Record<string, string> = {
  title: "title",
  category: "category",
  description: "description",
  status: "status",
  amount: "amount",
  target_date: "target_date",
};

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows: ownedGoals } = await pool.query(
          "SELECT * FROM goal WHERE user_id = $1 ORDER BY target_date ASC",
          [userId],
        );

        const { rows: participantGoals } = await pool.query(
          `SELECT gp.role, g.*
           FROM goal_participant gp
           JOIN goal g ON gp.goal_id = g.goal_id
           WHERE gp.user_id = $1`,
          [userId],
        );

        const allGoals: Record<string, any>[] = [...(ownedGoals || [])];
        participantGoals?.forEach((participant) => {
          const { role, ...goalData } = participant;
          allGoals.push({
            ...goalData,
            userRole: role,
          });
        });

        const uniqueGoals = allGoals.filter(
          (goal, index, self) =>
            index === self.findIndex((g) => g.goal_id === goal.goal_id),
        );

        const goalIds = uniqueGoals.map((goal) => goal.goal_id);
        if (goalIds.length === 0) {
          return NextResponse.json([], { status: 200 });
        }

        const { rows: participantCounts } = await pool.query(
          "SELECT goal_id FROM goal_participant WHERE goal_id = ANY($1::int[])",
          [goalIds],
        );

        const participantCountMap: Record<number, number> = {};
        participantCounts?.forEach((p) => {
          participantCountMap[p.goal_id] =
            (participantCountMap[p.goal_id] || 0) + 1;
        });

        const { rows: allocations } = await pool.query(
          "SELECT goal_id, allocated_amount FROM goal_participant WHERE goal_id = ANY($1::int[])",
          [goalIds],
        );

        const currentAmountMap: Record<number, number> = {};
        allocations?.forEach((a) => {
          currentAmountMap[a.goal_id] =
            (currentAmountMap[a.goal_id] || 0) + Number(a.allocated_amount || 0);
        });

        const goalsWithExtendedInfo = uniqueGoals.map((goal) => ({
          ...goal,
          current_amount: currentAmountMap[goal.goal_id] || 0,
          participantCount: participantCountMap[goal.goal_id] || 1,
          userRole: goal.userRole || "owner",
        }));

        return NextResponse.json(goalsWithExtendedInfo, { status: 200 });
      } catch (error) {
        console.error("Failed to fetch goals:", error);
        return NextResponse.json(
          { error: "Failed to fetch goals" },
          { status: 500 },
        );
      }
    }

    if (route === "with-participants") {
      try {
        const { rows: dataRaw } = await pool.query(
          `SELECT gp.goal_id, gp.user_id, gp.role, gp.allocated_amount,
                  g.title as g_title, g.category as g_category, g.description as g_description,
                  g.status as g_status, g.amount as g_amount, g.target_date as g_target_date, g.user_id as g_user_id
           FROM goal_participant gp
           JOIN goal g ON gp.goal_id = g.goal_id
           WHERE gp.user_id = $1
           ORDER BY g.target_date ASC`,
          [userId],
        );

        if (!dataRaw || dataRaw.length === 0) {
          return NextResponse.json([], { status: 200 });
        }

        const data = dataRaw.map((row) => ({
          goal_id: row.goal_id,
          user_id: row.user_id,
          role: row.role,
          allocated_amount: row.allocated_amount,
          goal: {
            goal_id: row.goal_id,
            title: row.g_title,
            category: row.g_category,
            description: row.g_description,
            status: row.g_status,
            amount: row.g_amount,
            target_date: row.g_target_date,
            user_id: row.g_user_id,
          },
        }));

        const goalIds = data.map((item) => item.goal_id);
        const { rows: participantCounts } = await pool.query(
          "SELECT goal_id, user_id, role FROM goal_participant WHERE goal_id = ANY($1::int[])",
          [goalIds],
        );

        const participantCountMap = participantCounts.reduce(
          (acc: Record<number, number>, p) => {
            acc[p.goal_id] = (acc[p.goal_id] || 0) + 1;
            return acc;
          },
          {},
        );

        const { rows: allAllocations } = await pool.query(
          "SELECT goal_id, allocated_amount FROM goal_participant WHERE goal_id = ANY($1::int[])",
          [goalIds],
        );

        const currentAmountMap: Record<number, number> = {};
        allAllocations.forEach((a) => {
          currentAmountMap[a.goal_id] =
            (currentAmountMap[a.goal_id] || 0) + Number(a.allocated_amount || 0);
        });

        const enhancedData = data.map((item) => ({
          ...item,
          goal: {
            ...item.goal,
            participantCount: participantCountMap[item.goal_id] || 1,
            current_amount: currentAmountMap[item.goal_id] || 0,
          },
        }));

        return NextResponse.json(enhancedData, { status: 200 });
      } catch (error) {
        console.error("Error fetching goals with participants:", error);
        return NextResponse.json(
          { error: "Failed to fetch goals" },
          { status: 500 },
        );
      }
    }

    if (route === "current-amounts") {
      try {
        const { rows: ownedGoals } = await pool.query(
          "SELECT goal_id FROM goal WHERE user_id = $1",
          [userId],
        );

        if (!ownedGoals || ownedGoals.length === 0) {
          return NextResponse.json({}, { status: 200 });
        }

        const goalIds = ownedGoals.map((g) => g.goal_id);
        const { rows: participants } = await pool.query(
          "SELECT goal_id, allocated_amount FROM goal_participant WHERE goal_id = ANY($1::int[])",
          [goalIds],
        );

        const currentAmounts: Record<string, number> = {};
        goalIds.forEach((id) => {
          currentAmounts[id] = 0;
        });
        participants?.forEach((p) => {
          currentAmounts[p.goal_id] =
            (currentAmounts[p.goal_id] || 0) + Number(p.allocated_amount || 0);
        });

        return NextResponse.json(currentAmounts, { status: 200 });
      } catch (error) {
        console.error("Error fetching current amounts:", error);
        return NextResponse.json(
          { error: "Failed to fetch current amounts" },
          { status: 500 },
        );
      }
    }

    if (route === "pending-invitations") {
      try {
        const { rows: rawData } = await pool.query(
          `SELECT gp.goal_id, gp.user_id, gp.role, gp.allocated_amount,
                  g.title as g_title, g.category as g_category, g.description as g_description,
                  g.status as g_status, g.amount as g_amount, g.target_date as g_target_date, g.user_id as g_user_id,
                  u.name as u_name
           FROM goal_participant gp
           JOIN goal g ON gp.goal_id = g.goal_id
           JOIN "user" u ON g.user_id = u.user_id
           WHERE gp.user_id = $1 AND gp.role = 'pending'
           ORDER BY g.target_date ASC`,
          [userId],
        );

        const data = rawData.map((row) => ({
          goal_id: row.goal_id,
          user_id: row.user_id,
          role: row.role,
          allocated_amount: row.allocated_amount,
          goal: {
            goal_id: row.goal_id,
            title: row.g_title,
            category: row.g_category,
            description: row.g_description,
            status: row.g_status,
            amount: row.g_amount,
            target_date: row.g_target_date,
            user_id: row.g_user_id,
            user: { name: row.u_name },
          },
        }));

        return NextResponse.json(data || [], { status: 200 });
      } catch (error) {
        console.error("Error fetching pending invitations:", error);
        return NextResponse.json(
          { error: "Failed to fetch pending invitations" },
          { status: 500 },
        );
      }
    }

    if (slug.length === 2 && slug[1] === "participants") {
      const goalId = parseInt(slug[0], 10);
      try {
        const { rows: data } = await pool.query(
          `SELECT gp.goal_id, gp.user_id, gp.role, gp.allocated_amount, u.name as user_name
           FROM goal_participant gp
           LEFT JOIN "user" u ON gp.user_id = u.user_id
           WHERE gp.goal_id = $1`,
          [goalId],
        );

        if (!data || data.length === 0) {
          return NextResponse.json([], { status: 200 });
        }

        const userParticipant = data.find((p) => p.user_id === userId);
        if (!userParticipant) {
          return NextResponse.json(
            { error: "Access denied to this goal" },
            { status: 403 },
          );
        }

        const enrichedParticipants = data.map((p) => ({
          goal_id: p.goal_id,
          user_id: p.user_id,
          role: p.role,
          allocated_amount: p.allocated_amount,
          user: { name: p.user_name || "Unknown User" },
        }));

        return NextResponse.json(enrichedParticipants, { status: 200 });
      } catch (error) {
        console.error("Error fetching goal participants:", error);
        return NextResponse.json(
          { error: "Failed to fetch goal participants" },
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
    const body = await request.json().catch(() => ({}));

    if (route === "create") {
      const { selectedFriends = [], ...goalData } = body;
      try {
        const { rows } = await pool.query(
          "INSERT INTO goal (title, category, description, status, amount, target_date, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
          [
            goalData.title,
            goalData.category,
            goalData.description,
            goalData.status,
            goalData.amount,
            new Date(goalData.target_date),
            userId,
          ],
        );
        const createdGoal = rows[0];

        await pool.query(
          "INSERT INTO goal_participant (goal_id, user_id, role, allocated_amount) VALUES ($1, $2, $3, $4)",
          [createdGoal.goal_id, userId, "owner", 0],
        );

        if (Array.isArray(selectedFriends) && selectedFriends.length > 0) {
          for (const friendId of selectedFriends) {
            await pool.query(
              "INSERT INTO goal_participant (goal_id, user_id, role, allocated_amount) VALUES ($1, $2, $3, $4)",
              [createdGoal.goal_id, friendId, "pending", 0],
            );
          }
        }

        return NextResponse.json(
          {
            message: "Goal created successfully",
            data: createdGoal,
            participants:
              (Array.isArray(selectedFriends) ? selectedFriends.length : 0) + 1,
          },
          { status: 201 },
        );
      } catch (error) {
        console.error("PG insert error:", error);
        return NextResponse.json(
          { error: "Failed to create goal" },
          { status: 500 },
        );
      }
    }

    if (route === "allocate") {
      const { allocations } = body;
      try {
        if (!allocations || typeof allocations !== "object") {
          return NextResponse.json(
            { error: "Invalid allocations data" },
            { status: 400 },
          );
        }

        const allocationEntries = Object.entries(allocations).filter(
          ([_, amount]) => Number(amount) > 0,
        );
        if (allocationEntries.length === 0) {
          return NextResponse.json(
            { error: "No valid allocations provided" },
            { status: 400 },
          );
        }

        const completedGoals: number[] = [];

        for (const [rawGoalId, amount] of allocationEntries) {
          const goalId = parseInt(rawGoalId, 10);
          const { rows: existingRows } = await pool.query(
            "SELECT allocated_amount FROM goal_participant WHERE goal_id = $1 AND user_id = $2",
            [goalId, userId],
          );
          const existingParticipant = existingRows[0];

          if (existingParticipant) {
            const newAmount =
              Number(existingParticipant.allocated_amount || 0) +
              Number(amount);
            await pool.query(
              "UPDATE goal_participant SET allocated_amount = $1 WHERE goal_id = $2 AND user_id = $3",
              [newAmount, goalId, userId],
            );
          } else {
            const { rows: goalRows } = await pool.query(
              "SELECT user_id FROM goal WHERE goal_id = $1",
              [goalId],
            );
            const goalData = goalRows[0];
            if (!goalData) {
              throw new Error("Goal not found");
            }
            if (goalData.user_id !== userId) {
              return NextResponse.json(
                { error: "Access denied to this goal" },
                { status: 403 },
              );
            }
            await pool.query(
              "INSERT INTO goal_participant (goal_id, user_id, role, allocated_amount) VALUES ($1, $2, $3, $4)",
              [goalId, userId, "owner", Number(amount)],
            );
          }

          const { rows: gDataRows } = await pool.query(
            "SELECT amount, status FROM goal WHERE goal_id = $1",
            [goalId],
          );
          const goalData = gDataRows[0];
          if (!goalData) continue;

          const { rows: allParticipants } = await pool.query(
            "SELECT allocated_amount FROM goal_participant WHERE goal_id = $1",
            [goalId],
          );
          const totalAllocated =
            allParticipants.reduce(
              (sum: number, p: { allocated_amount?: number }) =>
                sum + Number(p.allocated_amount || 0),
              0,
            ) || 0;

          if (
            totalAllocated >= goalData.amount &&
            goalData.status !== "completed"
          ) {
            await pool.query("UPDATE goal SET status = $1 WHERE goal_id = $2", [
              "completed",
              goalId,
            ]);
            completedGoals.push(goalId);
          } else if (goalData.status === "pending" && totalAllocated > 0) {
            await pool.query("UPDATE goal SET status = $1 WHERE goal_id = $2", [
              "in-progress",
              goalId,
            ]);
          }
        }

        const updatedGoals = [];
        for (const rawGoalId of Object.keys(allocations)) {
          const goalId = parseInt(rawGoalId, 10);
          try {
            const { rows: gRows } = await pool.query(
              "SELECT * FROM goal WHERE goal_id = $1",
              [goalId],
            );
            const goalData = gRows[0];
            if (goalData) {
              const { rows: pRows } = await pool.query(
                "SELECT allocated_amount FROM goal_participant WHERE goal_id = $1",
                [goalId],
              );
              const totalAllocated =
                pRows.reduce(
                  (sum: number, p: { allocated_amount?: number }) =>
                    sum + Number(p.allocated_amount || 0),
                  0,
                ) || 0;
              updatedGoals.push({
                ...goalData,
                current_amount: totalAllocated,
              });
            }
          } catch (error) {
            console.error(
              `Error fetching updated data for goal ${goalId}:`,
              error,
            );
          }
        }

        return NextResponse.json(
          {
            message: "Allocations processed successfully",
            allocations,
            completedGoals,
            updatedGoals,
          },
          { status: 200 },
        );
      } catch (error) {
        console.error("Error processing allocations:", error);
        return NextResponse.json(
          { error: "Failed to process allocations" },
          { status: 500 },
        );
      }
    }

    if (slug.length === 2 && slug[1] === "accept-invitation") {
      const goalId = parseInt(slug[0], 10);
      try {
        const { rowCount } = await pool.query(
          "UPDATE goal_participant SET role = $1 WHERE goal_id = $2 AND user_id = $3 AND role = $4",
          ["collaborator", goalId, userId, "pending"],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Invitation not found or already processed" },
            { status: 404 },
          );
        }
        const { rows: updatedParticipants } = await pool.query(
          "SELECT * FROM goal_participant WHERE goal_id = $1 AND user_id = $2",
          [goalId, userId],
        );
        return NextResponse.json(
          {
            message: "Invitation accepted successfully",
            data: updatedParticipants[0],
          },
          { status: 200 },
        );
      } catch (error) {
        console.error("Error accepting invitation:", error);
        return NextResponse.json(
          { error: "Failed to accept invitation" },
          { status: 500 },
        );
      }
    }

    if (slug.length === 2 && slug[1] === "reject-invitation") {
      const goalId = parseInt(slug[0], 10);
      try {
        const { rowCount } = await pool.query(
          "DELETE FROM goal_participant WHERE goal_id = $1 AND user_id = $2 AND role = $3",
          [goalId, userId, "pending"],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Invitation not found or already processed" },
            { status: 404 },
          );
        }
        const { rows: remainingParticipants } = await pool.query(
          "SELECT user_id, role FROM goal_participant WHERE goal_id = $1",
          [goalId],
        );
        return NextResponse.json(
          {
            message: "Goal invitation rejected successfully",
            deletedParticipant: { count: rowCount },
            remainingParticipants: remainingParticipants.length,
          },
          { status: 200 },
        );
      } catch (error) {
        console.error("Error rejecting invitation:", error);
        return NextResponse.json(
          { error: "Failed to reject invitation" },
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
      try {
        const goalId = parseInt(slug[1] || body.goal_id, 10);
        const { goal_id: _ignored, ...updateFields } = body;

        if (updateFields.target_date) {
          updateFields.target_date = new Date(updateFields.target_date);
        }

        const updates: string[] = [];
        const values: unknown[] = [];
        let i = 1;
        for (const [key, value] of Object.entries(updateFields)) {
          const col = ALLOWED_GOAL_COLUMNS[key];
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

        values.push(goalId, userId);
        const { rows, rowCount } = await pool.query(
          `UPDATE goal SET ${updates.join(", ")} WHERE goal_id = $${i} AND user_id = $${i + 1} RETURNING *`,
          values,
        );

        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Goal not found or unauthorized" },
            { status: 404 },
          );
        }

        return NextResponse.json(rows[0], { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to update goal" },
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
      try {
        const goalId = parseInt(slug[1] || body.goal_id, 10);
        const { rowCount } = await pool.query(
          "DELETE FROM goal WHERE goal_id = $1 AND user_id = $2",
          [goalId, userId],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Goal not found or unauthorized" },
            { status: 404 },
          );
        }
        return NextResponse.json(
          { message: "Goal deleted successfully" },
          { status: 200 },
        );
      } catch {
        return NextResponse.json(
          { error: "Failed to delete goal" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
