import { Request, Response } from 'express';
import pool from '../db/pool';
import jwt from 'jsonwebtoken';
import { RecurringTransaction } from '../models/recurringTransaction';

const ALLOWED_RECURRING_COLUMNS: Record<string, string> = {
  description: 'description',
  type: 'type',
  amount: 'amount',
  category: 'category',
  frequency: 'frequency',
  repeatDay: '"repeatDay"',
  endDate: '"endDate"',
  isActive: '"isActive"',
};

export const getAllRecurringTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub as string;
  try {
    const { rows: data } = await pool.query(
      'SELECT * FROM "recurring_transaction" WHERE user_id = $1',
      [userId]
    );

    res.status(200).json(data);
  } catch {
    res.status(500).json({ error: 'Failed to fetch recurring transactions' });
  }
};

export const createRecurringTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const t: RecurringTransaction = req.body;

  try {
    const { rows } = await pool.query(
      `INSERT INTO "recurring_transaction" (description, type, amount, category, frequency, "repeatDay", "endDate", "isActive", user_id) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [
        t.description,
        t.type,
        t.amount,
        t.category,
        t.frequency,
        (t as any).repeatDay,
        (t as any).endDate,
        (t as any).isActive,
        userId,
      ]
    );
    res.status(201).json({ message: 'Recurring transaction created', data: rows[0] });
  } catch (error) {
    console.error('Pg insert error:', error);
    res.status(500).json({ error: 'Failed to create recurring transaction' });
  }
};

export const deleteRecurringTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub as string;
  const { recTransId } = req.body;

  try {
    const { rowCount } = await pool.query(
      'DELETE FROM "recurring_transaction" WHERE rec_trans_id = $1 AND user_id = $2 RETURNING *',
      [recTransId, userId]
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Recurring transaction not found' });
      return;
    }

    res.status(200).json({ message: 'Recurring transaction deleted successfully' });
  } catch (error) {
    console.error('Pg delete error:', error);
    res.status(500).json({ error: 'Failed to delete recurring transaction' });
  }
};

export const updateRecurringTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub as string;
  try {
    const { recTransId, ...updateFields } = req.body;

    const setParts: string[] = [];
    const values: any[] = [recTransId, userId];
    let paramIdx = 3;

    for (const [key, val] of Object.entries(updateFields)) {
      const col = ALLOWED_RECURRING_COLUMNS[key];
      if (!col) continue;
      setParts.push(`${col} = $${paramIdx}`);
      values.push(val);
      paramIdx++;
    }

    if (setParts.length === 0) {
      res.status(400).json({ error: 'No valid fields to update' });
      return;
    }

    const { rows, rowCount } = await pool.query(
      `UPDATE "recurring_transaction" SET ${setParts.join(', ')} WHERE rec_trans_id = $1 AND user_id = $2 RETURNING *`,
      values
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Recurring transaction not found' });
      return;
    }

    res.status(200).json({ message: 'Recurring transaction updated', data: rows });
  } catch (error) {
    console.error('Pg update error:', error);
    res.status(500).json({ error: 'Failed to update recurring transaction' });
  }
};
