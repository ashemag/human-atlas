import {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Compass,
  Eye,
  EyeOff,
  Layers,
  MapPin,
  X,
} from 'lucide-react';
import type {Atlas, Concept} from '../anatomy';
import type {Language, MessageKey} from '../localization';
import {
  resolveConceptName,
  TERMINOLOGY_OVERLAY,
  TERMINOLOGY_SOURCES,
} from '../terminology';
import {createSearchMatcher} from '../search-normalization';
import type {
  DetailCategory,
  DetailInspectLayers,
  ProInspectConceptData,
  ProInspectDetailItem,
  ProInspectStructuredFacts,
  ProjectedPin,
} from './types';

const FACT_FIELD_ORDER: (keyof ProInspectStructuredFacts)[] = [
  'origin',
  'insertion',
  'action',
  'innervation',
  'bloodSupply',
  'originOrRoot',
  'course',
  'branches',
  'territory',
  'location',
  'morphology',
  'relations',
  'functionSummary',
];

interface Props {
  atlas: Atlas;
  concept: Concept;
  data: ProInspectConceptData;
  language: Language;
  t: (key: MessageKey, values?: Record<string, number | string>) => string;
  layers: DetailInspectLayers;
  selectedDetailId: string | null;
  hoveredDetailId: string | null;
  projectedPins: readonly ProjectedPin[];
  loading: boolean;
  onSelectDetail: (detailId: string | null, focusCamera?: boolean) => void;
  onChangeLayers: (next: DetailInspectLayers) => void;
  onSwitchBilateral: (bilateralConceptId: string) => void;
  onExit: () => void;
}

export default function DetailInspectPanel({
  atlas,
  concept,
  data,
  language,
  t,
  layers,
  selectedDetailId,
  hoveredDetailId,
  projectedPins,
  loading,
  onSelectDetail,
  onChangeLayers,
  onSwitchBilateral,
  onExit,
}: Props) {
  const [filterText, setFilterText] = useState('');
  const [activeCategory, setActiveCategory] = useState<DetailCategory | 'all'>('all');
  const [orientationOpen, setOrientationOpen] = useState(false);
  const [mobileDetent, setMobileDetent] = useState<'peek' | 'expanded'>('peek');
  const swipeRef = useRef<{startY: number} | null>(null);

  useEffect(() => {
    setMobileDetent('peek');
  }, [concept.id]);

  const handleGrabTouchStart = (event: React.TouchEvent) => {
    if (event.touches.length !== 1) return;
    swipeRef.current = {startY: event.touches[0].clientY};
  };

  const handleGrabTouchEnd = (event: React.TouchEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || !event.changedTouches.length) return;
    const deltaY = event.changedTouches[0].clientY - start.startY;
    if (deltaY < -32) {
      setMobileDetent('expanded');
    } else if (deltaY > 36) {
      setMobileDetent('peek');
    }
  };

  const conceptsById = useMemo(
    () => new Map(atlas.concepts.map(c => [c.id, c])),
    [atlas],
  );

  const conceptTitle = useMemo(
    () => resolveConceptName(concept, language, TERMINOLOGY_OVERLAY, TERMINOLOGY_SOURCES),
    [concept, language],
  );

  const availableCategories = useMemo(() => {
    const set = new Set<DetailCategory>();
    for (const item of data.details) set.add(item.category);
    return [...set];
  }, [data.details]);

  const filteredDetails = useMemo(() => {
    const matches = createSearchMatcher(filterText);
    return data.details.filter(item => {
      if (activeCategory !== 'all' && item.category !== activeCategory) return false;
      if (!filterText.trim()) return true;
      return (
        matches(item.nameVi) ||
        matches(item.nameEn) ||
        (item.nameLatin ? matches(item.nameLatin) : false) ||
        (item.ta2Id ? matches(item.ta2Id) : false)
      );
    });
  }, [activeCategory, data.details, filterText]);

  const selectedDetail: ProInspectDetailItem | null = useMemo(
    () => data.details.find(d => d.id === selectedDetailId) ?? null,
    [data.details, selectedDetailId],
  );

  const hoveredDetail: ProInspectDetailItem | null = useMemo(
    () =>
      hoveredDetailId && hoveredDetailId !== selectedDetailId
        ? data.details.find(d => d.id === hoveredDetailId) ?? null
        : null,
    [data.details, hoveredDetailId, selectedDetailId],
  );

  const bilateralConcept = data.bilateralPairId
    ? conceptsById.get(data.bilateralPairId)
    : undefined;

  const hasAttachments = useMemo(
    () =>
      data.inspectArchetype === 'muscle_attachment' ||
      data.details.some(d => d.category === 'origin' || d.category === 'insertion'),
    [data.details, data.inspectArchetype],
  );

  const hasRelated = useMemo(
    () =>
      (data.relatedConceptIds?.length ?? 0) > 0 ||
      data.details.some(d => d.relatedConceptIds.length > 0),
    [data.details, data.relatedConceptIds],
  );

  const attachmentBoneIds = useMemo(() => {
    const ids = new Set<string>(data.relatedConceptIds ?? []);
    for (const d of data.details) {
      for (const r of d.relatedConceptIds) ids.add(r);
    }
    return [...ids].filter(id => conceptsById.has(id));
  }, [conceptsById, data.details, data.relatedConceptIds]);

  const factEntries = useMemo(() => {
    if (!data.structuredFacts) return [];
    const list: {key: keyof ProInspectStructuredFacts; label: string; value: string; page?: number}[] = [];
    for (const key of FACT_FIELD_ORDER) {
      const field = data.structuredFacts[key];
      if (!field?.vi && !field?.en) continue;
      const value = language === 'vi' ? field.vi : (field.en || field.vi);
      list.push({
        key,
        label: t(`proInspect.fact.${key}` as MessageKey),
        value,
        page: field.sourcePage,
      });
    }
    return list;
  }, [data.structuredFacts, language, t]);

  const coverageTier =
    data.coverageTier ??
    (data.faceRegionRle
      ? 'surface_mapped'
      : data.details.some(d => Boolean(d.partId) && d.placementStatus !== 'unplaced')
        ? 'subpart_interactive'
        : 'textbook_structured');
  const tierLabel = t(`proInspect.tier.${coverageTier}` as MessageKey);

  const categoryLabel = (category: DetailCategory): string =>
    t(`proInspect.category.${category}` as MessageKey);

  const archetypeLabel = t(`proInspect.archetype.${data.inspectArchetype}` as MessageKey);

  const primaryName = (item: ProInspectDetailItem) =>
    language === 'vi' ? item.nameVi : item.nameEn;
  const secondaryName = (item: ProInspectDetailItem) =>
    language === 'vi' ? item.nameEn : item.nameVi;
  const primarySummary = (item: ProInspectDetailItem) =>
    language === 'vi' ? item.summaryVi : item.summaryEn;
  const primaryPearl = (item: ProInspectDetailItem) =>
    language === 'vi' ? item.clinicalPearlVi : item.clinicalPearlEn;

  return (
    <>
      <div className="pro-pin-overlay" aria-hidden={projectedPins.length === 0}>
        <svg className="pro-pin-callouts" aria-hidden="true">
          {projectedPins.map(pin => (
            pin.anchorX !== undefined && pin.anchorY !== undefined ? (
              <line
                key={`line-${pin.detailId}`}
                x1={pin.anchorX}
                y1={pin.anchorY}
                x2={pin.x}
                y2={pin.y}
                className={`pro-pin-callout-line ${pin.selected ? 'is-selected' : ''}`}
                style={{opacity: pin.opacity}}
              />
            ) : null
          ))}
        </svg>
        {projectedPins.map(pin => (
          <button
            key={pin.detailId}
            type="button"
            className={`pro-pin-button ${pin.selected ? 'is-selected' : ''} ${
              pin.hovered || pin.detailId === hoveredDetailId ? 'is-hovered' : ''
            }`}
            style={{
              transform: `translate3d(${pin.x}px, ${pin.y}px, 0) translate(-50%, -50%)`,
              opacity: pin.opacity,
            }}
            onClick={() => onSelectDetail(pin.detailId, true)}
            aria-label={pin.label}
            title={pin.label}
          >
            <span className={`pro-pin-dot cat-${pin.category}`} />
            <span className="pro-pin-label">{pin.label}</span>
          </button>
        ))}
      </div>

      {orientationOpen && data.orientationGuide && (
        <aside
          className="pro-orientation-popover glass"
          aria-label={t('proInspect.orientationTitle')}
        >
          <div className="pro-inspect-head-top">
            <h4>{t('proInspect.orientationTitle')}</h4>
            <button
              type="button"
              className="icon-button"
              onClick={() => setOrientationOpen(false)}
              aria-label={t('controls.closePanel')}
              title={t('controls.closePanel')}
            >
              <X size={16} />
            </button>
          </div>
          <p style={{margin: 0}}>
            {language === 'vi'
              ? data.orientationGuide.summaryVi
              : data.orientationGuide.summaryEn}
          </p>
          {(language === 'vi'
            ? data.orientationGuide.landmarksVi
            : data.orientationGuide.landmarksEn)?.length ? (
            <ul>
              {(language === 'vi'
                ? data.orientationGuide.landmarksVi
                : data.orientationGuide.landmarksEn
              )?.map(item => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
        </aside>
      )}

      {selectedDetail && (
        <article
          className="pro-annotation-card glass"
          aria-label={primaryName(selectedDetail)}
        >
          <div className="pro-annotation-head">
            <div>
              <span className="pro-badge-pill">{categoryLabel(selectedDetail.category)}</span>
              {selectedDetail.placementStatus === 'unplaced' && (
                <span className="pro-unplaced-tag">{t('proInspect.unplacedBadge')}</span>
              )}
              {selectedDetail.ta2Id && (
                <span
                  className="pro-badge-pill pro-badge-pill--muted"
                  style={{marginLeft: 5}}
                >
                  {selectedDetail.ta2Id}
                </span>
              )}
            </div>
            <button
              type="button"
              className="pro-close-btn"
              onClick={() => onSelectDetail(null, false)}
              aria-label={t('controls.closePanel')}
              title={t('controls.closePanel')}
            >
              <X size={16} />
            </button>
          </div>
          <h3 className="pro-annotation-title">{primaryName(selectedDetail)}</h3>
          <div className="pro-annotation-alt">{secondaryName(selectedDetail)}</div>
          {selectedDetail.nameLatin && (
            <div className="pro-annotation-latin">{selectedDetail.nameLatin}</div>
          )}
          <p className="pro-annotation-summary">{primarySummary(selectedDetail)}</p>
          {selectedDetail.placementStatus === 'unplaced' && (
            <p className="pro-hover-hint">{t('proInspect.unplacedNotice')}</p>
          )}
          {primaryPearl(selectedDetail) && (
            <div className="pro-annotation-pearl">
              <strong>{t('proInspect.clinicalPearl')}</strong>
              {primaryPearl(selectedDetail)}
            </div>
          )}
          {selectedDetail.relatedConceptIds.length > 0 && (
            <div>
              <div className="pro-annotation-related-heading">
                {t('proInspect.relatedLabel')}
              </div>
              <div className="pro-annotation-related">
                {selectedDetail.relatedConceptIds.map(relId => {
                  const relConcept = conceptsById.get(relId);
                  if (!relConcept) return null;
                  const relLabel = resolveConceptName(
                    relConcept,
                    language,
                    TERMINOLOGY_OVERLAY,
                    TERMINOLOGY_SOURCES,
                  );
                  return <span key={relId}>{relLabel}</span>;
                })}
              </div>
            </div>
          )}
          <div className="pro-annotation-source">
            <strong>{t('proInspect.sourceLabel')}:</strong> {selectedDetail.sourceRef}
          </div>
        </article>
      )}

      <aside
        className={`pro-inspect-panel glass pro-inspect-panel--${mobileDetent}`}
        data-detent={mobileDetent}
        aria-label={t('proInspect.panelTitle')}
      >
        <div
          className="pro-inspect-grab-zone"
          onTouchStart={handleGrabTouchStart}
          onTouchEnd={handleGrabTouchEnd}
        >
          <button
            type="button"
            className="sheet-drag-handle"
            onClick={() => setMobileDetent(d => d === 'peek' ? 'expanded' : 'peek')}
            aria-expanded={mobileDetent === 'expanded'}
            aria-label={t('sheet.dragHandle')}
            title={t(mobileDetent === 'expanded' ? 'sheet.collapse' : 'sheet.expand')}
          >
            <span className="sheet-drag-pill" aria-hidden="true"/>
          </button>
          <div className="pro-inspect-head">
            <div className="pro-inspect-head-top">
              <div className="pro-detail-tier-row">
                <span className="pro-badge-pill">{archetypeLabel}</span>
                <span className="pro-badge-pill pro-badge-pill--muted">
                  {tierLabel}
                </span>
              </div>
              <span className="pro-inspect-count">
                {t('proInspect.detailCount', {count: data.details.length})}
              </span>
            </div>
            <div className="pro-inspect-title-row">
              <h2
                className="pro-inspect-title"
                onClick={() => setMobileDetent(d => d === 'peek' ? 'expanded' : 'peek')}
              >
                {conceptTitle}
              </h2>
              <div className="pro-mobile-head-actions">
                <button
                  type="button"
                  className="pro-mobile-head-btn"
                  onClick={() => setMobileDetent(d => d === 'peek' ? 'expanded' : 'peek')}
                  aria-expanded={mobileDetent === 'expanded'}
                  aria-label={t(mobileDetent === 'expanded' ? 'sheet.collapse' : 'sheet.expand')}
                  title={t(mobileDetent === 'expanded' ? 'sheet.collapse' : 'sheet.expand')}
                >
                  {mobileDetent === 'expanded' ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
                </button>
                <button
                  type="button"
                  className="pro-mobile-head-btn pro-mobile-exit-btn"
                  onClick={onExit}
                  aria-label={t('proInspect.exit')}
                  title={t('proInspect.exit')}
                >
                  <X size={17} />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="pro-mobile-quick-bar" role="toolbar" aria-label={t('proInspect.panelTitle')}>
          <button
            type="button"
            className={layers.showAllPins ? 'active' : ''}
            aria-pressed={layers.showAllPins}
            onClick={() => onChangeLayers({...layers, showAllPins: !layers.showAllPins})}
          >
            {layers.showAllPins ? <Eye size={14} /> : <EyeOff size={14} />}
            <span>{t(layers.showAllPins ? 'proInspect.pinsShowAll' : 'proInspect.pinsSelectedOnly')}</span>
          </button>
          {hasAttachments && (
            <button
              type="button"
              className={layers.showAttachments ? 'active' : ''}
              aria-pressed={layers.showAttachments}
              onClick={() => onChangeLayers({...layers, showAttachments: !layers.showAttachments})}
            >
              <MapPin size={14} />
              <span>{t('proInspect.attachmentsToggle')}</span>
            </button>
          )}
          {hasRelated && (
            <button
              type="button"
              className={layers.showRelatedGhosts ? 'active' : ''}
              aria-pressed={layers.showRelatedGhosts}
              onClick={() => onChangeLayers({...layers, showRelatedGhosts: !layers.showRelatedGhosts})}
            >
              <Layers size={14} />
              <span>{t('proInspect.relatedToggle')}</span>
            </button>
          )}
          {data.orientationGuide && (
            <button
              type="button"
              className={orientationOpen ? 'active' : ''}
              aria-pressed={orientationOpen}
              onClick={() => setOrientationOpen(open => !open)}
            >
              <Compass size={14} />
              <span>{t('proInspect.orientationBtn')}</span>
            </button>
          )}
        </div>

        {selectedDetail && (
          <div className="pro-mobile-inline-annotation" aria-label={primaryName(selectedDetail)}>
            <div className="pro-mobile-ann-head">
              <span className={`pro-pin-dot cat-${selectedDetail.category}`} />
              <span className="pro-mobile-ann-title">{primaryName(selectedDetail)}</span>
              <span className="pro-badge-pill">{categoryLabel(selectedDetail.category)}</span>
              <button
                type="button"
                className="pro-close-btn pro-mobile-ann-close"
                onClick={() => onSelectDetail(null, false)}
                aria-label={t('controls.closePanel')}
                title={t('controls.closePanel')}
              >
                <X size={14} />
              </button>
            </div>
            <p className="pro-mobile-ann-summary">{primarySummary(selectedDetail)}</p>
            <div className="pro-mobile-ann-extra">
              <div className="pro-annotation-alt">{secondaryName(selectedDetail)}</div>
              {selectedDetail.nameLatin && (
                <div className="pro-annotation-latin">{selectedDetail.nameLatin}</div>
              )}
              {primaryPearl(selectedDetail) && (
                <div className="pro-annotation-pearl">
                  <strong>{t('proInspect.clinicalPearl')}</strong>
                  {primaryPearl(selectedDetail)}
                </div>
              )}
              <div className="pro-annotation-source">
                <strong>{t('proInspect.sourceLabel')}:</strong> {selectedDetail.sourceRef}
              </div>
            </div>
          </div>
        )}

        <div className="pro-inspect-expandable">
          <div className="pro-inspect-expandable-head">
          {bilateralConcept && (
            <button
              type="button"
              className="pro-bilateral-btn"
              onClick={() => onSwitchBilateral(bilateralConcept.id)}
            >
              <ArrowLeftRight size={13} />
              <span>{t('proInspect.compareOpposite')}</span>
            </button>
          )}
          {(factEntries.length > 0 || (data.inspectArchetype === 'muscle_attachment' && attachmentBoneIds.length > 0)) && (
            <section className="pro-facts-card" aria-label={t('proInspect.factsHeading')}>
              <div className="pro-facts-head">
                <span>{t('proInspect.factsHeading')}</span>
                {data.hmu2025Ref?.pages?.length ? (
                  <span className="pro-facts-page">
                    HMU 2025 · {t('proInspect.pageShort', {page: data.hmu2025Ref.pages[0]})}
                  </span>
                ) : null}
              </div>
              {factEntries.map(row => (
                <div key={row.key} className="pro-facts-row">
                  <div className="pro-facts-label">
                    <span>{row.label}</span>
                    {row.page !== undefined && (
                      <span className="pro-facts-page">{t('proInspect.pageShort', {page: row.page})}</span>
                    )}
                  </div>
                  <div className="pro-facts-value">{row.value}</div>
                </div>
              ))}
              {data.inspectArchetype === 'muscle_attachment' && attachmentBoneIds.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`pro-ghost-bones-btn ${layers.showRelatedGhosts ? 'active' : ''}`}
                    aria-pressed={layers.showRelatedGhosts}
                    onClick={() =>
                      onChangeLayers({
                        ...layers,
                        showRelatedGhosts: !layers.showRelatedGhosts,
                      })
                    }
                  >
                    <Layers size={12} />
                    <span>
                      {layers.showRelatedGhosts
                        ? t('proInspect.hideAttachmentBones')
                        : t('proInspect.showAttachmentBones', {count: attachmentBoneIds.length})}
                    </span>
                  </button>
                  <div className="pro-annotation-related">
                    {attachmentBoneIds.map(relId => {
                      const relConcept = conceptsById.get(relId);
                      if (!relConcept) return null;
                      return (
                        <span key={relId}>
                          {resolveConceptName(
                            relConcept,
                            language,
                            TERMINOLOGY_OVERLAY,
                            TERMINOLOGY_SOURCES,
                          )}
                        </span>
                      );
                    })}
                  </div>
                </>
              )}
              {data.hmu2025Ref?.sectionHeading && (
                <div className="pro-facts-ref">{data.hmu2025Ref.sectionHeading}</div>
              )}
            </section>
          )}
          {hoveredDetail && (
            <p className="pro-hover-hint">
              → {primaryName(hoveredDetail)} ({secondaryName(hoveredDetail)})
            </p>
          )}
          {!hoveredDetail && data.details.length > 0 && (
            <p className="pro-hover-hint">{t('proInspect.hoverHint')}</p>
          )}
          {loading && <p className="pro-hover-hint">{t('proInspect.loading')}</p>}
          {data.details.length > 0 && (
            <input
              type="search"
              className="pro-inspect-search"
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
              placeholder={t('proInspect.searchPlaceholder')}
              aria-label={t('proInspect.searchPlaceholder')}
            />
          )}
        </div>

        {availableCategories.length > 1 && (
          <div className="pro-inspect-cats">
            <button
              type="button"
              className={activeCategory === 'all' ? 'active' : ''}
              onClick={() => setActiveCategory('all')}
            >
              {t('proInspect.categoryAll')}
            </button>
            {availableCategories.map(cat => (
              <button
                key={cat}
                type="button"
                className={activeCategory === cat ? 'active' : ''}
                onClick={() => setActiveCategory(cat)}
              >
                {categoryLabel(cat)}
              </button>
            ))}
          </div>
        )}

        <div className="pro-inspect-list">
          {data.details.length === 0 ? (
            <p className="pro-hover-hint" style={{padding: '8px 2px'}}>
              {t('proInspect.emptyCurated')}
            </p>
          ) : filteredDetails.length === 0 ? (
            <p className="pro-hover-hint" style={{padding: '8px 2px'}}>
              {t('proInspect.emptyFiltered')}
            </p>
          ) : (
            filteredDetails.map(item => {
              const selected = item.id === selectedDetailId;
              const isUnplaced = item.placementStatus === 'unplaced';
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`pro-detail-row ${selected ? 'is-selected' : ''} ${
                    isUnplaced ? 'is-unplaced' : ''
                  }`}
                  onClick={() => onSelectDetail(item.id, !isUnplaced)}
                >
                  <span
                    className={`pro-pin-dot cat-${item.category}`}
                    style={{marginTop: 5, ...(isUnplaced ? {opacity: 0.45} : {})}}
                  />
                  <span className="pro-detail-row-text">
                    <span className="pro-detail-row-title">
                      {primaryName(item)}
                      {isUnplaced && (
                        <span className="pro-unplaced-tag">{t('proInspect.unplacedBadge')}</span>
                      )}
                    </span>
                    <span className="pro-detail-row-sub">
                      {secondaryName(item)}
                      {item.ta2Id ? ` · ${item.ta2Id}` : ''}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
        </div>
      </aside>

      <nav className="pro-inspect-toolbar glass" aria-label={t('proInspect.panelTitle')}>
        <button
          type="button"
          className="exit-btn"
          onClick={onExit}
          aria-label={t('proInspect.exit')}
          title={t('proInspect.exit')}
        >
          <X size={15} />
          <span>{t('proInspect.exit')}</span>
        </button>

        <button
          type="button"
          className={layers.showAllPins ? 'active' : ''}
          aria-pressed={layers.showAllPins}
          onClick={() =>
            onChangeLayers({...layers, showAllPins: !layers.showAllPins})
          }
        >
          {layers.showAllPins ? <Eye size={15} /> : <EyeOff size={15} />}
          <span>
            {t(
              layers.showAllPins
                ? 'proInspect.pinsShowAll'
                : 'proInspect.pinsSelectedOnly',
            )}
          </span>
        </button>

        {hasAttachments && (
          <button
            type="button"
            className={layers.showAttachments ? 'active' : ''}
            aria-pressed={layers.showAttachments}
            onClick={() =>
              onChangeLayers({...layers, showAttachments: !layers.showAttachments})
            }
          >
            <MapPin size={15} />
            <span>{t('proInspect.attachmentsToggle')}</span>
          </button>
        )}

        {hasRelated && (
          <button
            type="button"
            className={layers.showRelatedGhosts ? 'active' : ''}
            aria-pressed={layers.showRelatedGhosts}
            onClick={() =>
              onChangeLayers({
                ...layers,
                showRelatedGhosts: !layers.showRelatedGhosts,
              })
            }
          >
            <Layers size={15} />
            <span>{t('proInspect.relatedToggle')}</span>
          </button>
        )}

        {data.orientationGuide && (
          <button
            type="button"
            className={orientationOpen ? 'active' : ''}
            aria-pressed={orientationOpen}
            onClick={() => setOrientationOpen(open => !open)}
          >
            <Compass size={15} />
            <span>{t('proInspect.orientationBtn')}</span>
          </button>
        )}
      </nav>
    </>
  );
}
