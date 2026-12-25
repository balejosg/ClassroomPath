import React, { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { GroupLibraryDialog } from './group-library/GroupLibraryDialog';
import {
  type GroupLibraryGroup,
  type GroupLibraryTemplate,
  type LibraryTab,
  type PreviewState,
  filterGroupLibraryItems,
  getRulesPreviewCopy,
} from './group-library/group-library-helpers';
import { RulesPreviewModal } from './group-library/RulesPreviewModal';

export function GroupLibrary({
  userRole,
  isOpen,
  onClose,
}: {
  userRole?: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const t = useClassroomPathT();
  const canUse = userRole === 'admin' || userRole === 'teacher';
  const isAdmin = userRole === 'admin';

  const queryClient = useQueryClient();
  const cpUtils = cpTrpcReact.useUtils();

  const [tab, setTab] = useState<LibraryTab>('templates');
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState<PreviewState>(null);

  const rulesLimit = 50;

  const orgGroupsQuery = cpTrpcReact.groups.list.useQuery(undefined, {
    enabled: canUse && isOpen && isAdmin,
  });

  const templatesQuery = cpTrpcReact.templates.list.useQuery(undefined, {
    enabled: canUse && isOpen,
  });

  const templateRulesQuery = cpTrpcReact.templates.listRulesPaginated.useQuery(
    {
      templateId: preview?.id ?? '',
      limit: rulesLimit,
      offset: preview?.offset ?? 0,
      search: preview?.search.trim() ? preview.search.trim() : undefined,
    },
    {
      enabled: canUse && isOpen && preview !== null,
    }
  );

  const invalidateOpenPathGroupsList = () =>
    queryClient.invalidateQueries({ queryKey: ['groups.list'] });

  const invalidateGroupLists = async () => {
    await Promise.all([
      invalidateOpenPathGroupsList(),
      cpUtils.groups.list.invalidate(),
      cpUtils.groups.libraryList.invalidate(),
    ]);
  };

  const invalidateOrgGroupsList = async () => {
    await Promise.all([invalidateOpenPathGroupsList(), cpUtils.groups.list.invalidate()]);
  };

  const updateMutation = cpTrpcReact.groups.update.useMutation({
    onSuccess: invalidateGroupLists,
  });

  const importTemplateMutation = cpTrpcReact.templates.import.useMutation({
    onSuccess: invalidateOrgGroupsList,
  });

  const publishTemplateMutation = cpTrpcReact.templates.publishFromGroup.useMutation({
    async onSuccess() {
      await cpUtils.templates.list.invalidate();
    },
  });

  const orgGroups = (orgGroupsQuery.data ?? []) as GroupLibraryGroup[];
  const templates = (templatesQuery.data ?? []) as GroupLibraryTemplate[];

  const filteredOrgGroups = useMemo(
    () =>
      filterGroupLibraryItems(
        orgGroups,
        search,
        (group) => `${group.displayName ?? ''} ${group.name ?? ''}`
      ),
    [orgGroups, search]
  );

  const filteredTemplates = useMemo(
    () =>
      filterGroupLibraryItems(
        templates,
        search,
        (template) =>
          `${template.displayName ?? ''} ${template.name ?? ''} ${template.description ?? ''}`
      ),
    [templates, search]
  );

  const close = () => {
    setTab('templates');
    setSearch('');
    setPreview(null);
    onClose();
  };

  if (!canUse) return null;

  const previewCopy = getRulesPreviewCopy(t);

  return (
    <>
      {isOpen && (
        <>
          <GroupLibraryDialog
            isAdmin={isAdmin}
            tab={tab}
            search={search}
            onClose={close}
            onSearchChange={setSearch}
            onTabChange={setTab}
            orgGroupsLoading={orgGroupsQuery.isLoading}
            templatesLoading={templatesQuery.isLoading}
            filteredOrgGroups={filteredOrgGroups}
            filteredTemplates={filteredTemplates}
            importDisabled={importTemplateMutation.isPending}
            updateDisabled={updateMutation.isPending}
            publishDisabled={publishTemplateMutation.isPending}
            onPreviewTemplate={(templateId) =>
              setPreview({ id: templateId, search: '', offset: 0 })
            }
            onImportTemplate={(templateId) => importTemplateMutation.mutate({ templateId })}
            onUpdateGroupVisibility={(groupId, visibility) =>
              updateMutation.mutate({ id: groupId, visibility })
            }
            onPublishTemplate={(group) =>
              publishTemplateMutation.mutate({
                groupId: group.id,
                name: group.name,
                displayName: group.displayName || group.name,
              })
            }
            t={t}
          />

          {preview !== null && (
            <RulesPreviewModal
              title={previewCopy.title}
              subtitle={previewCopy.subtitle}
              search={preview.search}
              onSearchChange={(next) =>
                setPreview((current) =>
                  current ? { ...current, search: next, offset: 0 } : current
                )
              }
              primaryActionLabel={previewCopy.primaryActionLabel}
              onPrimaryAction={() => importTemplateMutation.mutate({ templateId: preview.id })}
              primaryActionDisabled={importTemplateMutation.isPending}
              onClose={() => setPreview(null)}
              isLoading={templateRulesQuery.isLoading}
              page={templateRulesQuery.data}
              offset={preview.offset}
              onPrevPage={() =>
                setPreview((current) =>
                  current
                    ? { ...current, offset: Math.max(0, current.offset - rulesLimit) }
                    : current
                )
              }
              onNextPage={() =>
                setPreview((current) =>
                  current ? { ...current, offset: current.offset + rulesLimit } : current
                )
              }
              emptyText={t('groupLibrary.preview.empty')}
              t={t}
            />
          )}
        </>
      )}
    </>
  );
}
