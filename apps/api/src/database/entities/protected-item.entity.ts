import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { ExternalIds } from './media-item.entity';

/**
 * User-protected items ("never suggest deleting this").
 * Keyed by source + provider item id so protection survives across scans.
 */
@Entity('protected_item')
@Index(['sourceId', 'providerItemId'], { unique: true })
export class ProtectedItem {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  sourceId: number;

  @Column()
  providerItemId: string;

  @Column()
  title: string;

  /**
   * External ids captured at protect time, so protection also survives the
   * media server re-creating the item under a new provider id.
   */
  @Column({ type: 'simple-json', nullable: true })
  externalIds: ExternalIds | null;

  @CreateDateColumn()
  createdAt: Date;
}
