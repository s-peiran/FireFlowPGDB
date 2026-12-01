import { Request, Response } from 'express';
import pool from '../db/pool';
import jwt from 'jsonwebtoken';

function sanitizeUser(row: Record<string, any>) {
  const monthlySavings = Number(row.monthlySavings ?? row.monthly_savings ?? 0);
  const monthlyResetDate = Number(row.monthlyResetDate ?? row.monthly_reset_date ?? 1);
  return {
    user_id: row.user_id,
    username: row.username,
    email: row.email,
    name: row.name,
    monthlySavings,
    monthly_savings: monthlySavings,
    monthlyResetDate,
    monthly_reset_date: monthlyResetDate,
  };
}

export const getMyUser = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;

  try {
    const { rows } = await pool.query(
      'SELECT user_id, username, email, name, "monthlySavings", "monthlyResetDate" FROM "user" WHERE user_id = $1',
      [userId]
    );
    const user = rows[0];

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.status(200).json(sanitizeUser(user));
  } catch (error) {
    console.error('PG fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch user' });
  }
};

export const getFilteredUsers = async (req: Request, res: Response) => {
  const { username } = req.body;
  const userId = (req.user as jwt.JwtPayload).sub;

  try {
    const { rows: users } = await pool.query(
      'SELECT username, name FROM "user" WHERE username ILIKE $1 AND user_id != $2',
      [`%${username || ''}%`, userId]
    );

    res.status(200).json(users);
  } catch (error) {
    console.error('PG filter error:', error);
    res.status(500).json({ error: 'Failed to fetch filtered users' });
  }
};

const ALLOWED_USER_COLUMNS: Record<string, string> = {
  username: 'username',
  name: 'name',
  monthlySavings: '"monthlySavings"',
  monthly_savings: '"monthlySavings"',
  monthlyResetDate: '"monthlyResetDate"',
  monthly_reset_date: '"monthlyResetDate"',
};

export const updateUser = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const body = req.body ?? {};

  try {
    const updates: string[] = [];
    const values: any[] = [];
    const seenCols = new Set<string>();
    let i = 1;

    for (const [key, value] of Object.entries(body)) {
      const col = ALLOWED_USER_COLUMNS[key];
      if (!col || seenCols.has(col)) continue;
      seenCols.add(col);
      updates.push(`${col} = $${i}`);
      values.push(value);
      i++;
    }

    if (updates.length === 0) {
      res.status(400).json({ error: 'No valid fields provided for update' });
      return;
    }

    values.push(userId);

    const query = `UPDATE "user" SET ${updates.join(', ')} WHERE user_id = $${i} RETURNING user_id, username, email, name, "monthlySavings", "monthlyResetDate"`;
    const { rows } = await pool.query(query, values);
    const user = rows[0];

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.status(200).json(sanitizeUser(user));
  } catch (error) {
    console.error('PG update error:', error);
    res.status(500).json({ error: 'Failed to update user' });
  }
};

export const deleteUser = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;

  try {
    await pool.query('DELETE FROM "user" WHERE user_id = $1', [userId]);
    res.status(200).json({ message: 'User deleted successfully' });
  } catch {
    res.status(500).json({ error: 'Failed to delete user' });
  }
};

export const getUserSavings = async (req: Request, res: Response) => {
  const user_id = (req.user as jwt.JwtPayload).sub;

  try {
    const { rows: userRows } = await pool.query(
      'SELECT user_id FROM "user" WHERE user_id = $1',
      [user_id]
    );
    const user = userRows[0];

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { rows: allocations } = await pool.query(
      'SELECT allocated_amount FROM goal_participant WHERE user_id = $1',
      [user_id]
    );

    const totalAllocated =
      allocations?.reduce(
        (sum: number, allocation: any) => sum + Number(allocation.allocated_amount || 0),
        0
      ) || 0;

    const today = new Date();
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const startOfLastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);

    const { rows: transaction } = await pool.query(
      'SELECT amount, type, "dateTime" FROM "transaction" WHERE user_id = $1 AND "dateTime" < $2',
      [user_id, firstOfMonth]
    );

    const { rows: transaction2 } = await pool.query(
      'SELECT amount, type, "dateTime" FROM "transaction" WHERE user_id = $1 AND "dateTime" >= $2 AND "dateTime" < $3',
      [user_id, startOfLastMonth, firstOfMonth]
    );

    let totalIncome = 0;
    let totalExpenses = 0;

    transaction?.forEach((tx) => {
      if (tx.type === 'income') {
        totalIncome += Number(tx.amount || 0);
      } else if (tx.type === 'expense') {
        totalExpenses += Number(tx.amount || 0);
      }
    });

    let totalIncomeLastMonth = 0;
    let totalExpensesLastMonth = 0;

    transaction2?.forEach((tx) => {
      if (tx.type === 'income') {
        totalIncomeLastMonth += Number(tx.amount || 0);
      } else if (tx.type === 'expense') {
        totalExpensesLastMonth += Number(tx.amount || 0);
      }
    });

    const baseSavings = totalIncome - totalExpenses;
    const baseSavingsLastMonth = totalIncomeLastMonth - totalExpensesLastMonth;
    const availableSavings = Math.max(0, baseSavings - totalAllocated);
    const availableSavingsLastMonth = Math.min(baseSavingsLastMonth, availableSavings);

    res.status(200).json({
      availableSavings,
      availableSavingsLastMonth,
      totalAllocated,
      baseSavings,
    });
  } catch (error) {
    console.error('Error calculating user savings:', error);
    res.status(500).json({ error: 'Failed to calculate savings' });
  }
};
