import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { ExternalIds } from './media-item.entity';

/**
 * A durable record of "the user settled this item" — they dismissed the
 * suggestion or chose to downgrade it — so scans never re-suggest it. Kept
 * separate from recommendations because those are pruned with old scans,
 * and keyed by external ids as well as the provider item id because media
 * servers can re-create an item under a new id (e.g. Plex after a
 * downgrade's file swap).
 */
@Entity('settled_item')
@Index(['sourceId', 'providerItemId'])
export class SettledItem {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  sourceId: number;

  @Column()
  providerItemId: string;

  @Column({ type: 'simple-json' })
  externalIds: ExternalIds;

  @Column()
  title: string;

  @Column({ type: 'varchar' })
  reason: 'dismissed' | 'downgraded';

  @CreateDateColumn()
  createdAt: Date;
}
