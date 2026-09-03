import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Recommendation } from './recommendation.entity';

export type RecycleBinStatus = 'binned' | 'restored' | 'purged';

export interface MovedFile {
  /** Absolute path where the file lived, in this container's namespace. */
  originalPath: string;
  /** Absolute path inside the recycle bin directory. */
  binPath: string;
}

/** Files moved to the recycle bin, pending purge after the retention window. */
@Entity('recycle_bin_entry')
@Index(['status'])
export class RecycleBinEntry {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  recommendationId: number;

  @ManyToOne(() => Recommendation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'recommendationId' })
  recommendation: Recommendation;

  @Column()
  title: string;

  @Column({ type: 'simple-json' })
  files: MovedFile[];

  @Column({ type: 'bigint', default: 0 })
  sizeBytes: number;

  @Column({ type: 'varchar', default: 'binned' })
  status: RecycleBinStatus;

  /**
   * Why the files were binned. 'delete' entries credit their full size to the
   * reclaimed counter when purged; 'downgrade' entries credit nothing at purge
   * — the net saving was already credited when a scan confirmed the swap.
   */
  @Column({ type: 'varchar', default: 'delete' })
  origin: 'delete' | 'downgrade';

  /**
   * Downgrade entries only: the *arr quality profile the item had before the
   * downgrade, so a restore can switch it back.
   */
  @Column({ type: 'int', nullable: true })
  previousQualityProfileId: number | null;

  @CreateDateColumn()
  movedAt: Date;

  @Column({ type: 'datetime' })
  purgeAfter: Date;

  @Column({ type: 'datetime', nullable: true })
  resolvedAt: Date | null;
}
