<script setup>
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { ChevronDown, Check } from "@lucide/vue";
import { ref } from "vue";
defineProps(["options", "label"]);
const value = defineModel(),
  open = ref(false);
</script>
<template>
  <Popover v-model:open="open"
    ><PopoverTrigger as-child
      ><Button variant="outline" class="ctrl"
        ><slot />{{ value || label }}<ChevronDown /></Button
    ></PopoverTrigger>
    <PopoverContent align="end" class="options"
      ><Button
        v-for="item in options"
        :key="item"
        variant="ghost"
        @click="
          value = item;
          open = false;
        "
        >{{ item || label
        }}<Check v-if="value === item" /></Button></PopoverContent
  ></Popover>
</template>
