<script setup lang="ts">
import { computed, h, onMounted, ref } from "vue";
import {
  getSubtitleAudit,
  getSubtitleDecisions,
  getSubtitleRollout,
  patchSubtitleRollout,
  postSubtitleIntervention,
} from "../api";
import {
  canIntervene,
  formatConfidence,
  toStatusTagType,
  type DecisionState,
} from "./subtitle-validation-helpers";

interface DecisionItem {
  decisionRecordId: number;
  filePath: string;
  sourceTool: string;
  state: DecisionState;
  confidence: number;
  reasons: string[];
  createdAt: string;
}

interface AuditItem {
  attemptId: number;
  decisionRecordId: number;
  mode: "dry-run" | "manual-confirm" | "full-auto";
  status: "pending-review" | "action-running" | "action-complete" | "aborted" | "failed";
  reason: string;
  actor: "system" | "operator";
  createdAt: string;
  actions: Array<{ name: string; status: string; reason?: string }>;
}

interface RolloutPolicy {
  stage: "observe-only" | "manual-confirm" | "full-auto";
  percentage: number;
  falsePositiveRollbackThreshold: number;
}

interface RolloutPayload {
  policy: RolloutPolicy;
  monitoring: {
    falsePositiveRate: number;
    decisions: {
      pass: number;
      fail: number;
      uncertain: number;
    };
  };
}

const loading = ref(false);
const savingRollout = ref(false);
const stateFilter = ref<"all" | DecisionState>("all");
const decisions = ref<DecisionItem[]>([]);
const audit = ref<AuditItem[]>([]);
const rollout = ref<RolloutPayload | null>(null);

const rolloutForm = ref({
  stage: "observe-only" as RolloutPolicy["stage"],
  percentage: 0,
  falsePositiveRollbackThreshold: 0.2,
});

const pendingReviews = computed(() => audit.value.filter((item) => canIntervene(item.status)));

async function refresh() {
  loading.value = true;
  try {
    const [decisionRes, auditRes, rolloutRes] = await Promise.all([
      getSubtitleDecisions(stateFilter.value === "all" ? undefined : { state: stateFilter.value, limit: 50 }),
      getSubtitleAudit(),
      getSubtitleRollout(),
    ]);

    decisions.value = decisionRes.data.items;
    audit.value = auditRes.data.items;
    rollout.value = rolloutRes.data;
    rolloutForm.value = {
      stage: rolloutRes.data.policy.stage,
      percentage: rolloutRes.data.policy.percentage,
      falsePositiveRollbackThreshold: rolloutRes.data.policy.falsePositiveRollbackThreshold,
    };
  } finally {
    loading.value = false;
  }
}

async function intervene(attemptId: number, action: "approve" | "reject") {
  await postSubtitleIntervention(attemptId, action);
  await refresh();
}

async function saveRolloutPolicy() {
  savingRollout.value = true;
  try {
    await patchSubtitleRollout({
      rolloutStage: rolloutForm.value.stage,
      rolloutPercentage: rolloutForm.value.percentage,
      falsePositiveRollbackThreshold: rolloutForm.value.falsePositiveRollbackThreshold,
    });
    await refresh();
  } finally {
    savingRollout.value = false;
  }
}

onMounted(refresh);
</script>

<template>
  <section class="flex flex-col gap-6">
    <n-card title="字幕验证灰度与监控" :bordered="false" class="bg-zinc-900/60">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        <n-statistic label="Fail 判定" :value="rollout?.monitoring.decisions.fail ?? 0" />
        <n-statistic label="Pass 判定" :value="rollout?.monitoring.decisions.pass ?? 0" />
        <n-statistic label="误判率" :value="`${Math.round((rollout?.monitoring.falsePositiveRate ?? 0) * 100)}%`" />
      </div>
      <div class="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
        <n-select
          v-model:value="rolloutForm.stage"
          :options="[
            { label: 'Observe Only', value: 'observe-only' },
            { label: 'Manual Confirm', value: 'manual-confirm' },
            { label: 'Full Auto', value: 'full-auto' },
          ]"
        />
        <n-input-number v-model:value="rolloutForm.percentage" :min="0" :max="100" />
        <n-input-number v-model:value="rolloutForm.falsePositiveRollbackThreshold" :min="0" :max="1" :step="0.01" />
      </div>
      <div class="mt-4">
        <n-button type="primary" :loading="savingRollout" @click="saveRolloutPolicy">保存灰度策略</n-button>
      </div>
    </n-card>

    <n-card title="人工干预队列" :bordered="false" class="bg-zinc-900/60">
      <div v-if="pendingReviews.length === 0" class="text-zinc-400">当前没有待确认记录</div>
      <div v-else class="flex flex-col gap-3">
        <div v-for="item in pendingReviews" :key="item.attemptId" class="rounded border border-zinc-700 p-3">
          <div class="text-sm text-zinc-300">Attempt #{{ item.attemptId }} / Decision #{{ item.decisionRecordId }}</div>
          <div class="mt-2 text-xs text-zinc-400">{{ item.reason }}</div>
          <div class="mt-3 flex gap-2">
            <n-button size="small" type="success" @click="intervene(item.attemptId, 'approve')">批准</n-button>
            <n-button size="small" type="error" @click="intervene(item.attemptId, 'reject')">拒绝</n-button>
          </div>
        </div>
      </div>
    </n-card>

    <n-card title="决策明细" :bordered="false" class="bg-zinc-900/60">
      <template #header-extra>
        <n-select
          v-model:value="stateFilter"
          :options="[
            { label: '全部', value: 'all' },
            { label: 'Pass', value: 'pass' },
            { label: 'Fail', value: 'fail' },
            { label: 'Uncertain', value: 'uncertain' },
          ]"
          class="w-40"
          @update:value="refresh"
        />
      </template>
      <n-data-table
        :loading="loading"
        :columns="[
          { title: 'Decision', key: 'decisionRecordId' },
          { title: 'File', key: 'filePath' },
          { title: 'Source', key: 'sourceTool' },
          {
            title: 'State',
            key: 'state',
            render: (row: DecisionItem) => h('span', { class: 'text-xs' }, row.state),
          },
          {
            title: 'Confidence',
            key: 'confidence',
            render: (row: DecisionItem) => formatConfidence(row.confidence),
          },
          {
            title: 'Reasons',
            key: 'reasons',
            render: (row: DecisionItem) => row.reasons.join(', '),
          },
        ]"
        :data="decisions"
        :pagination="{ pageSize: 10 }"
      />
    </n-card>

    <n-card title="处置时间线" :bordered="false" class="bg-zinc-900/60">
      <n-timeline>
        <n-timeline-item
          v-for="item in audit"
          :key="item.attemptId"
          :type="toStatusTagType(item.status)"
          :title="`Attempt #${item.attemptId} · ${item.status}`"
          :time="item.createdAt"
        >
          <div class="text-xs text-zinc-300">{{ item.reason }}</div>
          <div class="mt-1 text-xs text-zinc-500">actor: {{ item.actor }} · mode: {{ item.mode }}</div>
        </n-timeline-item>
      </n-timeline>
    </n-card>
  </section>
</template>
