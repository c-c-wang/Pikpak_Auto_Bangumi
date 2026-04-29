<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getConfig, getJimakuEntry } from '../api';
import { mergeJimakuSettings, sortJimakuRows, type JimakuSortField, type JimakuSortOrder } from '../jimaku-ui';
import { NButton, NCard, NEmpty, NInputNumber, NSelect, NSkeleton } from 'naive-ui';

interface JimakuItem {
  name: string;
  sizeBytes: number;
  sizeLabel: string;
  publishLabel: string;
  extension: string;
  mappingState: string;
  mappingConfidence: number;
}

const loading = ref(false);
const entryId = ref(11837);
const title = ref('Jimaku');
const rows = ref<JimakuItem[]>([]);
const sortField = ref<JimakuSortField>('date');
const sortOrder = ref<JimakuSortOrder>('asc');

const sortOptions = [
  { label: 'Name', value: 'name' },
  { label: 'Size', value: 'size' },
  { label: 'Date', value: 'date' },
];

const orderOptions = [
  { label: 'Ascending', value: 'asc' },
  { label: 'Descending', value: 'desc' },
];

const sortedRows = computed(() => sortJimakuRows(rows.value, sortField.value, sortOrder.value));

const loadSettings = async () => {
  const res = await getConfig();
  const settings = mergeJimakuSettings(res.data?.jimaku);
  sortField.value = settings.defaultTableSort;
  sortOrder.value = settings.defaultTableSortOrder;
};

const loadEntry = async () => {
  loading.value = true;
  try {
    const res = await getJimakuEntry(entryId.value);
    title.value = res.data?.title || 'Jimaku';
    rows.value = res.data?.items || [];
  } finally {
    loading.value = false;
  }
};

onMounted(async () => {
  await loadSettings();
  await loadEntry();
});
</script>

<template>
  <div class="max-w-6xl mx-auto space-y-6">
    <div class="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        <h1 class="text-2xl font-bold text-zinc-100">Jimaku Subtitle Browser</h1>
        <p class="text-sm text-zinc-400">Browse a Jimaku entry, inspect mapping confidence, and sort subtitle rows.</p>
      </div>
      <div class="grid grid-cols-1 gap-3 md:grid-cols-4">
        <div>
          <label class="mb-1 block text-xs font-medium text-zinc-400">Entry ID</label>
          <n-input-number v-model:value="entryId" :min="1" />
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-zinc-400">Sort</label>
          <n-select v-model:value="sortField" :options="sortOptions" />
        </div>
        <div>
          <label class="mb-1 block text-xs font-medium text-zinc-400">Order</label>
          <n-select v-model:value="sortOrder" :options="orderOptions" />
        </div>
        <div class="flex items-end">
          <n-button type="primary" block @click="loadEntry">Load Entry</n-button>
        </div>
      </div>
    </div>

    <n-card :title="title" class="rounded-xl shadow-sm">
      <div v-if="loading" class="space-y-3">
        <n-skeleton v-for="index in 5" :key="index" text :repeat="2" />
      </div>

      <n-empty v-else-if="sortedRows.length === 0" description="No Jimaku items available" />

      <div v-else class="overflow-x-auto">
        <table class="min-w-full text-left text-sm text-zinc-200">
          <thead>
            <tr class="border-b border-zinc-800 text-zinc-400">
              <th class="px-3 py-2">Name</th>
              <th class="px-3 py-2">Size</th>
              <th class="px-3 py-2">Date</th>
              <th class="px-3 py-2">Mapping</th>
              <th class="px-3 py-2">Confidence</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in sortedRows" :key="row.name" class="border-b border-zinc-900 align-top">
              <td class="px-3 py-3">
                <div class="font-medium text-zinc-100">{{ row.name }}</div>
                <div class="text-xs text-zinc-500">{{ row.extension }}</div>
              </td>
              <td class="px-3 py-3">{{ row.sizeLabel }}</td>
              <td class="px-3 py-3">{{ row.publishLabel }}</td>
              <td class="px-3 py-3">
                <span :class="row.mappingState === 'matched' ? 'text-emerald-400' : row.mappingState === 'ambiguous' ? 'text-amber-400' : 'text-zinc-500'">
                  {{ row.mappingState }}
                </span>
              </td>
              <td class="px-3 py-3">{{ Math.round(row.mappingConfidence * 100) }}%</td>
            </tr>
          </tbody>
        </table>
      </div>
    </n-card>
  </div>
</template>