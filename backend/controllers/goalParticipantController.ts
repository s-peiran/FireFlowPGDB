import { Request, Response } from 'express';
import pool from '../db/pool';
import jwt from 'jsonwebtoken';

export const getGoalParticipants = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  try {
    const { rows: data } = await pool.query(
      `SELECT gp.*
       FROM goal_participant gp
       WHERE gp.goal_id IN (
         SELECT goal_id FROM goal_participant WHERE user_id = $1
         UNION
         SELECT goal_id FROM goal WHERE user_id = $1
       )`,
      [userId]
    );

    res.status(200).json(data);
  } catch (error) {
    console.error('Error fetching goal participants:', error);
    res.status(500).json({ error: 'Failed to fetch goals' });
  }
};

export const createGoalParticipant = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const { goal_id, role = 'collaborator', allocated_amount = 0 } = req.body;

  try {
    const { rows: ownedRows } = await pool.query(
      'SELECT goal_id FROM goal WHERE goal_id = $1 AND user_id = $2',
      [goal_id, userId]
    );
    if (ownedRows.length === 0) {
      res.status(403).json({ error: 'Only the goal owner can add participants directly' });
      return;
    }

    const { rows: data } = await pool.query(
      'INSERT INTO goal_participant (goal_id, user_id, role, allocated_amount) VALUES ($1, $2, $3, $4) RETURNING *',
      [goal_id, userId, role, Number(allocated_amount) || 0]
    );
    res.status(201).json({ message: 'Goal participant created', data: data[0] });
  } catch (error) {
    console.error('PG insert error:', error);
    res.status(500).json({ error: 'Failed to create goal participant' });
  }
};

const ALLOWED_PARTICIPANT_COLUMNS: Record<string, string> = {
  role: 'role',
  allocated_amount: 'allocated_amount',
};

export const updateGoalParticipant = async (req: Request, res: Response) => {
  try {
    const user_id = (req.user as jwt.JwtPayload).sub;
    const { goal_id, ...updateFields } = req.body;

    const updates: string[] = [];
    const values: any[] = [];
    let i = 1;
    for (const [key, value] of Object.entries(updateFields)) {
      const col = ALLOWED_PARTICIPANT_COLUMNS[key];
      if (!col) continue;
      updates.push(`${col} = $${i}`);
      values.push(value);
      i++;
    }

    if (updates.length === 0) {
      res.status(400).json({ error: 'No valid fields to update' });
      return;
    }

    values.push(goal_id);
    values.push(user_id);

    const { rowCount } = await pool.query(
      `UPDATE goal_participant SET ${updates.join(', ')} WHERE goal_id = $${i} AND user_id = $${i + 1}`,
      values
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Goal participant not found' });
      return;
    }
    res.status(200).json({ message: 'Goal participant updated' });
  } catch (error) {
    console.error('PG update error:', error);
    res.status(500).json({ error: 'Failed to update goal participant' });
  }
};

export const deleteGoalParticipant = async (req: Request, res: Response) => {
  try {
    const user_id = (req.user as jwt.JwtPayload).sub;
    const { goal_id } = req.body;

    const { rowCount } = await pool.query(
      'DELETE FROM goal_participant WHERE goal_id = $1 AND user_id = $2',
      [goal_id, user_id]
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Goal participant not found' });
      return;
    }
    res.status(200).json({ message: 'Goal participant deleted' });
  } catch (error) {
    console.error('PG delete error:', error);
    res.status(500).json({ error: 'Failed to delete goal participant' });
  }
};
