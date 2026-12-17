import React, { useMemo, useState } from 'react';
import {
  BookmarkCheck,
  Check,
  CheckSquare,
  FileAudio,
  FolderOpen,
  FolderPlus,
  ListMusic,
  Pencil,
  Search,
  Square,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { SavedLoopPreset, TrackCategory, TrackItem } from '../types/audio';
import { CATEGORY_COLORS } from '../storage/libraryStorage';
import { formatBytes, formatTime } from '../utils/format';

export const TRACK_DRAG_MIME = 'application/x-bgm-track-ids';

interface PlaylistSidebarProps {
  tracks: TrackItem[];
  categories: TrackCategory[];
  selectedCategoryFilter: string; // 'all' | 'uncategorized' | categoryId
  activeTrackId: string | null;
  presets: Record<string, SavedLoopPreset>;
  onSelectCategoryFilter: (filter: string) => void;
  onCreateCategory: (name: string, color?: string) => TrackCategory | null;
  onRenameCategory: (categoryId: string, newName: string) => void;
  onDeleteCategory: (categoryId: string) => void;
  onAssignTracksCategory: (trackIds: string[], categoryId: string | null) => void;
  onRemoveTracks: (trackIds: string[]) => void;
  onSelectTrack: (track: TrackItem) => void;
  onOpenFiles: () => void;
  onOpenFolder: () => void;
}

export const PlaylistSidebar: React.FC<PlaylistSidebarProps> = ({
  tracks,
  categories,
  selectedCategoryFilter,
  activeTrackId,
  presets,
  onSelectCategoryFilter,
  onCreateCategory,
  onRenameCategory,
  onDeleteCategory,
  onAssignTracksCategory,
  onRemoveTracks,
  onSelectTrack,
  onOpenFiles,
  onOpenFolder,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [isAddingCat, setIsAddingCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState(CATEGORY_COLORS[0]);

  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');

  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [dragOverFilter, setDragOverFilter] = useState<string | null>(null);

  const categoryMap = useMemo(() => {
    const map = new Map<string, TrackCategory>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  // 統計各分類曲目數
  const counts = useMemo(() => {
    const byCat = new Map<string, number>();
    let uncategorized = 0;
    for (const t of tracks) {
      if (!t.categoryId || !categoryMap.has(t.categoryId)) {
        uncategorized++;
      } else {
        byCat.set(t.categoryId, (byCat.get(t.categoryId) ?? 0) + 1);
      }
    }
    return { all: tracks.length, uncategorized, byCat };
  }, [tracks, categoryMap]);

  // 依所選分類與搜尋字串篩選曲目
  const visibleTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tracks.filter((t) => {
      const effectiveCat = t.categoryId && categoryMap.has(t.categoryId) ? t.categoryId : null;
      if (selectedCategoryFilter === 'uncategorized' && effectiveCat !== null) return false;
      if (
        selectedCategoryFilter !== 'all' &&
        selectedCategoryFilter !== 'uncategorized' &&
        effectiveCat !== selectedCategoryFilter
      ) {
        return false;
      }
      if (q && !t.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [tracks, categoryMap, selectedCategoryFilter, searchQuery]);

  const activeCustomCategory =
    selectedCategoryFilter !== 'all' && selectedCategoryFilter !== 'uncategorized'
      ? categoryMap.get(selectedCategoryFilter) ?? null
      : null;

  const handleConfirmAddCat = () => {
    const trimmed = newCatName.trim();
    if (!trimmed) {
      setIsAddingCat(false);
      return;
    }
    const created = onCreateCategory(trimmed, newCatColor);
    if (created) {
      onSelectCategoryFilter(created.id);
    }
    setNewCatName('');
    setNewCatColor(CATEGORY_COLORS[(categories.length + 1) % CATEGORY_COLORS.length]);
    setIsAddingCat(false);
  };

  const handleStartRename = (cat: TrackCategory) => {
    setEditingCatId(cat.id);
    setEditingCatName(cat.name);
  };

  const handleConfirmRename = () => {
    if (editingCatId && editingCatName.trim()) {
      onRenameCategory(editingCatId, editingCatName.trim());
    }
    setEditingCatId(null);
    setEditingCatName('');
  };

  const toggleSelectId = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allVisibleSelected =
    visibleTracks.length > 0 && visibleTracks.every((t) => selectedIds.has(t.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of visibleTracks) next.delete(t.id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const t of visibleTracks) next.add(t.id);
        return next;
      });
    }
  };

  // 曲目拖曳開始（若處於批次模式且該曲已勾選，則一次拖曳所有已勾選曲目）
  const handleTrackDragStart = (trackId: string, e: React.DragEvent) => {
    const idsToMove =
      batchMode && selectedIds.has(trackId) && selectedIds.size > 0
        ? Array.from(selectedIds)
        : [trackId];
    e.dataTransfer.setData(TRACK_DRAG_MIME, JSON.stringify(idsToMove));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleCategoryDragOver = (targetFilter: string, e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(TRACK_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOverFilter(targetFilter);
  };

  const handleCategoryDrop = (targetCategoryId: string | null, e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(TRACK_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFilter(null);
    try {
      const raw = e.dataTransfer.getData(TRACK_DRAG_MIME);
      const ids = JSON.parse(raw) as string[];
      if (Array.isArray(ids) && ids.length > 0) {
        onAssignTracksCategory(ids, targetCategoryId);
      }
    } catch {
      // ignore
    }
  };

  const selectedCount = selectedIds.size;

  return (
    <aside className="sidebar">
      {/* 標題列 */}
      <div className="panel-header">
        <span className="panel-title">
          <ListMusic size={16} /> 播放清單 ({tracks.length})
        </span>
        <button
          className="btn btn-xs btn-ghost"
          onClick={() => {
            setIsAddingCat((v) => !v);
            setNewCatColor(CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length]);
          }}
          title="新增自訂分類（例如：戰鬥曲、城鎮、軌跡系列）"
        >
          <FolderPlus size={12} /> 新增分類
        </button>
      </div>

      {/* 新增分類行內輸入 */}
      {isAddingCat && (
        <div className="cat-inline-form">
          <div className="cat-color-row">
            {CATEGORY_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`color-swatch ${newCatColor === color ? 'selected' : ''}`}
                style={{ backgroundColor: color }}
                onClick={() => setNewCatColor(color)}
                aria-label={`選擇顏色 ${color}`}
              />
            ))}
          </div>
          <div className="cat-input-row">
            <input
              type="text"
              placeholder="輸入分類名稱（例：戰鬥曲）"
              value={newCatName}
              autoFocus
              maxLength={28}
              onChange={(e) => setNewCatName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmAddCat();
                if (e.key === 'Escape') setIsAddingCat(false);
              }}
            />
            <button className="icon-btn" onClick={handleConfirmAddCat} title="建立分類">
              <Check size={14} />
            </button>
            <button className="icon-btn" onClick={() => setIsAddingCat(false)} title="取消">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 分類膠囊列（支援將曲目拖曳放上歸類） */}
      <div className="cat-pills">
        <button
          className={`cat-pill ${selectedCategoryFilter === 'all' ? 'active' : ''}`}
          onClick={() => onSelectCategoryFilter('all')}
        >
          全部 <em>{counts.all}</em>
        </button>
        <button
          className={`cat-pill ${selectedCategoryFilter === 'uncategorized' ? 'active' : ''} ${
            dragOverFilter === 'uncategorized' ? 'drop-target' : ''
          }`}
          onClick={() => onSelectCategoryFilter('uncategorized')}
          onDragOver={(e) => handleCategoryDragOver('uncategorized', e)}
          onDragLeave={() => setDragOverFilter(null)}
          onDrop={(e) => handleCategoryDrop(null, e)}
          title="拖曳曲目至此可移除分類"
        >
          未分類 <em>{counts.uncategorized}</em>
        </button>

        {categories.map((cat) => (
          <button
            key={cat.id}
            className={`cat-pill ${selectedCategoryFilter === cat.id ? 'active' : ''} ${
              dragOverFilter === cat.id ? 'drop-target' : ''
            }`}
            onClick={() => onSelectCategoryFilter(cat.id)}
            onDragOver={(e) => handleCategoryDragOver(cat.id, e)}
            onDragLeave={() => setDragOverFilter(null)}
            onDrop={(e) => handleCategoryDrop(cat.id, e)}
            title="點擊篩選；拖曳曲目至此可快速歸類"
          >
            <i className="cat-dot" style={{ backgroundColor: cat.color }} />
            <span className="cat-pill-name">{cat.name}</span>
            <em>{counts.byCat.get(cat.id) ?? 0}</em>
          </button>
        ))}
      </div>

      {/* 目前選中自訂分類的改名 / 刪除條 */}
      {activeCustomCategory && (
        <div className="active-cat-bar">
          {editingCatId === activeCustomCategory.id ? (
            <div className="cat-input-row">
              <input
                type="text"
                value={editingCatName}
                autoFocus
                maxLength={28}
                onChange={(e) => setEditingCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleConfirmRename();
                  if (e.key === 'Escape') setEditingCatId(null);
                }}
              />
              <button className="icon-btn" onClick={handleConfirmRename} title="儲存新名稱">
                <Check size={13} />
              </button>
              <button className="icon-btn" onClick={() => setEditingCatId(null)} title="取消">
                <X size={13} />
              </button>
            </div>
          ) : (
            <>
              <span className="active-cat-label">
                <i className="cat-dot" style={{ backgroundColor: activeCustomCategory.color }} />
                分類：{activeCustomCategory.name}
              </span>
              <div className="active-cat-actions">
                <button
                  className="icon-btn-subtle"
                  onClick={() => handleStartRename(activeCustomCategory)}
                  title="重新命名分類"
                >
                  <Pencil size={12} />
                </button>
                <button
                  className="icon-btn-subtle"
                  onClick={() => onDeleteCategory(activeCustomCategory.id)}
                  title="刪除分類（曲目會保留並回到未分類）"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* 搜尋與批次分類工具列 */}
      {tracks.length > 0 && (
        <div className="playlist-toolbar">
          <div className="search-box">
            <Search size={13} />
            <input
              type="text"
              placeholder="搜尋曲名..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button className="icon-btn-subtle" onClick={() => setSearchQuery('')} title="清除搜尋">
                <X size={12} />
              </button>
            )}
          </div>
          <button
            className={`btn btn-xs ${batchMode ? 'btn-loop-on' : 'btn-ghost'}`}
            onClick={() => {
              setBatchMode((v) => !v);
              setSelectedIds(new Set());
            }}
            title="開啟多選模式，一次將多首曲目歸類或移除"
          >
            <Tag size={12} />
            {batchMode ? '完成' : '批次'}
          </button>
        </div>
      )}

      {/* 批次歸類操作列 */}
      {batchMode && tracks.length > 0 && (
        <div className="batch-bar">
          <button className="btn btn-xs btn-ghost" onClick={toggleSelectAllVisible}>
            {allVisibleSelected ? '取消全選' : `全選 (${visibleTracks.length})`}
          </button>
          <select
            className="batch-select"
            value=""
            disabled={selectedCount === 0}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) return;
              onAssignTracksCategory(
                Array.from(selectedIds),
                val === '__uncategorized__' ? null : val,
              );
              setSelectedIds(new Set());
            }}
          >
            <option value="" disabled>
              將已選 ({selectedCount}) 移至...
            </option>
            <option value="__uncategorized__">未分類</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            className="icon-btn-subtle"
            disabled={selectedCount === 0}
            title="批次從清單移除已選曲目"
            onClick={() => {
              onRemoveTracks(Array.from(selectedIds));
              setSelectedIds(new Set());
            }}
          >
            <Trash2 size={13} />
          </button>
        </div>
      )}

      {/* 曲目清單本體 */}
      {tracks.length === 0 ? (
        <div className="empty-playlist" onClick={onOpenFiles}>
          <FileAudio size={34} className="empty-icon" />
          <p>將遊戲 OST 音檔或資料夾拖放至此</p>
          <span>支援 MP3 / WAV / FLAC / OGG / M4A</span>
          <button
            className="btn btn-accent btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              onOpenFolder();
            }}
          >
            <FolderOpen size={14} /> 開啟專輯資料夾
          </button>
        </div>
      ) : visibleTracks.length === 0 ? (
        <div className="empty-filter-state">
          <p>此分類／搜尋條件下尚無曲目</p>
          <span>可切換其他分類，或將曲目拖曳至上方分類標籤歸類</span>
        </div>
      ) : (
        <ul className="track-list">
          {visibleTracks.map((t) => {
            const isActive = t.id === activeTrackId;
            const saved = Boolean(presets[t.trackKey]);
            const bestScore = t.analysis?.candidates[0]?.confidenceScore;
            const cat = t.categoryId ? categoryMap.get(t.categoryId) ?? null : null;
            const isChecked = selectedIds.has(t.id);
            const displayDuration = t.durationSec ?? presets[t.trackKey]?.durationSec;

            return (
              <li
                key={t.id}
                draggable
                onDragStart={(e) => handleTrackDragStart(t.id, e)}
                className={`track-item ${isActive ? 'active' : ''}`}
                onClick={() => onSelectTrack(t)}
              >
                <div className="track-item-top">
                  {batchMode && (
                    <button
                      className="check-btn"
                      onClick={(e) => toggleSelectId(t.id, e)}
                      aria-label="勾選曲目"
                    >
                      {isChecked ? <CheckSquare size={14} /> : <Square size={14} />}
                    </button>
                  )}
                  <span className="track-name" title={t.filePath ?? t.name}>
                    {t.name}
                  </span>
                  <button
                    className="icon-btn-subtle"
                    title="從清單移除"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveTracks([t.id]);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                <div className="track-meta">
                  <span>{displayDuration ? formatTime(displayDuration) : formatBytes(t.fileSize)}</span>
                  <div className="track-badges">
                    {t.status === 'decoding' && <span className="badge badge-warn">解碼中</span>}
                    {t.status === 'analyzing' && (
                      <span className="badge badge-info">分析 {t.progress ?? 0}%</span>
                    )}
                    {t.status === 'error' && <span className="badge badge-err">錯誤</span>}
                    {t.status === 'ready' && bestScore !== undefined && (
                      <span className="badge badge-ok">{bestScore} 分</span>
                    )}
                    {saved && (
                      <span className="badge badge-saved" title="已記憶 Loop 設定">
                        <BookmarkCheck size={11} /> 已記憶
                      </span>
                    )}
                  </div>
                </div>

                {/* 單首快速分類列 */}
                {categories.length > 0 && (
                  <div className="track-cat-row" onClick={(e) => e.stopPropagation()}>
                    <i
                      className="cat-dot"
                      style={{ backgroundColor: cat ? cat.color : 'rgba(148,163,184,0.35)' }}
                    />
                    <select
                      className="track-cat-select"
                      value={cat ? cat.id : ''}
                      onChange={(e) =>
                        onAssignTracksCategory([t.id], e.target.value || null)
                      }
                      title="切換此曲目分類"
                    >
                      <option value="">未分類</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
};
