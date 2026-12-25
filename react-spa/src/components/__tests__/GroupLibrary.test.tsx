import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { GroupLibrary } from '../GroupLibrary';
import type { RulesPage } from '../group-library/group-library-helpers';

const mockInvalidate = vi.fn(async () => undefined);
const mockUpdateMutate = vi.fn();
const mockImportMutate = vi.fn();
const mockPublishMutate = vi.fn();

let updateMutationOptions: { onSuccess?: () => Promise<void> | void } | undefined;
let importMutationOptions: { onSuccess?: () => Promise<void> | void } | undefined;
let publishMutationOptions: { onSuccess?: () => Promise<void> | void } | undefined;

let orgGroups: Array<Record<string, unknown>> = [];
let templates: Array<Record<string, unknown>> = [];
let templateRules: { data: RulesPage | undefined; isLoading: boolean } = {
  data: undefined,
  isLoading: false,
};

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    useUtils: vi.fn(() => ({
      groups: {
        list: { invalidate: mockInvalidate },
        libraryList: { invalidate: mockInvalidate },
      },
      templates: {
        list: { invalidate: mockInvalidate },
      },
    })),
    groups: {
      list: {
        useQuery: vi.fn(() => ({ data: orgGroups, isLoading: false })),
      },
      update: {
        useMutation: vi.fn((options) => {
          updateMutationOptions = options;
          return { mutate: mockUpdateMutate, isPending: false };
        }),
      },
    },
    templates: {
      list: {
        useQuery: vi.fn(() => ({ data: templates, isLoading: false })),
      },
      listRulesPaginated: {
        useQuery: vi.fn(() => templateRules),
      },
      import: {
        useMutation: vi.fn((options) => {
          importMutationOptions = options;
          return { mutate: mockImportMutate, isPending: false };
        }),
      },
      publishFromGroup: {
        useMutation: vi.fn((options) => {
          publishMutationOptions = options;
          return { mutate: mockPublishMutate, isPending: false };
        }),
      },
    },
  },
}));

function renderWithQueryClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return {
    queryClient,
    ...render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>),
  };
}

describe('GroupLibrary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orgGroups = [];
    templates = [];
    templateRules = { data: undefined, isLoading: false };
    updateMutationOptions = undefined;
    importMutationOptions = undefined;
    publishMutationOptions = undefined;
  });

  it('renders the global templates for teachers and fires onClose from the Close button', () => {
    const onClose = vi.fn();
    renderWithQueryClient(<GroupLibrary userRole="teacher" isOpen onClose={onClose} />);

    expect(screen.getByRole('heading', { name: /Global templates/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lets admins change visibility and publish templates from the manage tab', () => {
    orgGroups = [
      {
        id: 'group-2',
        name: 'science',
        displayName: 'Science Policy',
        visibility: 'private',
        whitelistCount: 1,
        blockedSubdomainCount: 1,
        blockedPathCount: 1,
      },
    ];

    renderWithQueryClient(<GroupLibrary userRole="admin" isOpen onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    fireEvent.change(screen.getByDisplayValue('Private'), {
      target: { value: 'instance_public' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish template' }));

    expect(mockUpdateMutate).toHaveBeenCalledWith({
      id: 'group-2',
      visibility: 'instance_public',
    });
    expect(mockPublishMutate).toHaveBeenCalledWith({
      groupId: 'group-2',
      name: 'science',
      displayName: 'Science Policy',
    });
  });

  it('pages through a template preview and imports from it', () => {
    templates = [{ id: 'template-1', name: 'starter', displayName: 'Starter Template' }];
    templateRules = {
      data: {
        total: 60,
        hasMore: true,
        rules: [{ id: 'rule-1', type: 'allow', value: 'math.example.com' }],
      },
      isLoading: false,
    };

    renderWithQueryClient(<GroupLibrary userRole="teacher" isOpen onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('button', { name: 'Previous' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Import' })[1]);

    expect(mockImportMutate).toHaveBeenCalledWith({ templateId: 'template-1' });
  });

  it('opens the template preview and runs mutation invalidations on success', async () => {
    templates = [
      {
        id: 'template-1',
        name: 'starter',
        displayName: 'Starter Template',
        description: 'Base policy',
        ruleCount: 3,
      },
    ];
    templateRules = {
      data: {
        total: 1,
        hasMore: false,
        rules: [{ id: 'rule-2', type: 'allow', value: 'starter.example.com' }],
      },
      isLoading: false,
    };

    const onClose = vi.fn();
    const { queryClient } = renderWithQueryClient(
      <GroupLibrary userRole="admin" isOpen onClose={onClose} />
    );
    const invalidateQueriesSpy = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(screen.getByRole('button', { name: 'Templates' }));
    fireEvent.change(screen.getByPlaceholderText('Search by name...'), {
      target: { value: 'starter' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    expect(screen.getByRole('heading', { name: /template preview/i })).toBeInTheDocument();
    expect(screen.getByText('starter.example.com')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Search domain...'), {
      target: { value: 'starter.example.com' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Import' })[1]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Templates' })).toHaveClass('bg-slate-900');
    expect(screen.getByPlaceholderText('Search by name...')).toHaveValue('');
    expect(mockImportMutate).toHaveBeenCalledWith({ templateId: 'template-1' });

    await updateMutationOptions?.onSuccess?.();
    await importMutationOptions?.onSuccess?.();
    await publishMutationOptions?.onSuccess?.();

    expect(invalidateQueriesSpy).toHaveBeenCalledTimes(2);
    expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: ['groups.list'] });
    expect(mockInvalidate).toHaveBeenCalledTimes(4);
  });
});
