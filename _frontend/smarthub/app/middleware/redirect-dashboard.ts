export default defineNuxtRouteMiddleware((to) => {
  return navigateTo({ path: '/dashboard', query: to.query })
})
