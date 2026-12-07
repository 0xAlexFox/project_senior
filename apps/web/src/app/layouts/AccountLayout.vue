<script setup>
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { accountLinks } from '../../shared/config/navigation.js'
import { real } from '../../shared/api/real-client.js'

const route = useRoute()
const visibleLinks = computed(() =>
  real.enabled
    ? accountLinks.filter((link) =>
        ['/account', '/account/settings'].includes(link.to),
      )
    : accountLinks,
)
</script>

<template>
  <div class="account-frame container">
    <aside class="account-sidebar">
      <nav aria-label="Разделы кабинета" class="account-navigation">
        <RouterLink
          v-for="link in visibleLinks"
          :key="link.to"
          :to="link.to"
          class="button button-secondary"
          :class="{ 'is-current': route.path === link.to }"
          :aria-current="route.path === link.to ? 'page' : undefined"
          >{{ link.label }}</RouterLink
        >
      </nav>
    </aside>
    <div class="account-content"><slot /></div>
  </div>
</template>
