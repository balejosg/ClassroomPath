import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { GroupLibraryDialog } from '../GroupLibraryDialog';
import type { GroupLibraryGroup, GroupLibraryTemplate, LibraryTab } from '../group-library-helpers';
import { translateClassroomPathText, type ClassroomPathT } from '../../../i18n/classroompath-i18n';

const tEs: ClassroomPathT = (key, params) => translateClassroomPathText('es', key, params);

function renderDialog(
  tab: LibraryTab,
  overrides?: Partial<React.ComponentProps<typeof GroupLibraryDialog>>
) {
  const orgGroups: GroupLibraryGroup[] = [
    {
      id: 'group-1',
      name: 'math',
      displayName: 'Math Policy',
      whitelistCount: 2,
      blockedSubdomainCount: 1,
      blockedPathCount: 0,
      visibility: 'private',
    },
  ];
  const templates: GroupLibraryTemplate[] = [
    {
      id: 'template-1',
      name: 'starter',
      displayName: 'Starter Template',
      description: 'Base policy',
      ruleCount: 3,
    },
  ];

  const props: React.ComponentProps<typeof GroupLibraryDialog> = {
    isAdmin: true,
    tab,
    search: '',
    onClose: () => undefined,
    onSearchChange: () => undefined,
    onTabChange: () => undefined,
    orgGroupsLoading: false,
    templatesLoading: false,
    filteredOrgGroups: orgGroups,
    filteredTemplates: templates,
    importDisabled: false,
    updateDisabled: false,
    publishDisabled: false,
    onPreviewTemplate: () => undefined,
    onImportTemplate: () => undefined,
    onUpdateGroupVisibility: () => undefined,
    onPublishTemplate: () => undefined,
    t: tEs,
    ...overrides,
  };

  return render(<GroupLibraryDialog {...props} />);
}

describe('GroupLibraryDialog', () => {
  it('renders through an accessible localized dialog shell', () => {
    const onClose = vi.fn();

    renderDialog('templates', { onClose });

    expect(screen.getByRole('dialog', { name: /Catálogo de plantillas/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument();
    expect(screen.getByTestId('group-library-dialog-controls')).toBeInTheDocument();
    expect(screen.getByTestId('group-library-dialog-body')).toHaveClass('overflow-y-auto');

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('has no tab for shared groups, which the Groups page already lists', () => {
    renderDialog('templates');

    expect(screen.getByRole('button', { name: 'Plantillas' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Biblioteca' })).not.toBeInTheDocument();
    expect(screen.getByText(/pestaña «Biblioteca» de la página de grupos/)).toBeInTheDocument();
  });

  it('shows teachers the templates without a tab bar', () => {
    renderDialog('templates', { isAdmin: false });

    expect(screen.getByText('Starter Template')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Plantillas' })).not.toBeInTheDocument();
  });

  it('renders the templates tab and forwards import actions', () => {
    const onImportTemplate = vi.fn();
    const onPreviewTemplate = vi.fn();

    renderDialog('templates', { onImportTemplate, onPreviewTemplate });

    expect(
      screen.getByText(/Plantillas disponibles para todas las organizaciones/i)
    ).toBeInTheDocument();
    expect(screen.getByText('Starter Template')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Vista previa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));

    expect(onPreviewTemplate).toHaveBeenCalledWith('template-1');
    expect(onImportTemplate).toHaveBeenCalledWith('template-1');
  });

  it('renders the manage tab for admins and forwards visibility changes', () => {
    const onUpdateGroupVisibility = vi.fn();
    const onPublishTemplate = vi.fn();
    const onTabChange = vi.fn();
    const onSearchChange = vi.fn();

    renderDialog('manage', {
      onUpdateGroupVisibility,
      onPublishTemplate,
      onTabChange,
      onSearchChange,
    });

    fireEvent.change(screen.getByPlaceholderText('Buscar por nombre...'), {
      target: { value: 'math' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Plantillas' }));
    fireEvent.change(screen.getByDisplayValue('Privado'), {
      target: { value: 'instance_public' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar plantilla' }));

    expect(onSearchChange).toHaveBeenCalledWith('math');
    expect(onTabChange).toHaveBeenCalledWith('templates');
    expect(onUpdateGroupVisibility).toHaveBeenCalledWith('group-1', 'instance_public');
    expect(onPublishTemplate).toHaveBeenCalledWith({
      id: 'group-1',
      name: 'math',
      displayName: 'Math Policy',
    });
  });
});
