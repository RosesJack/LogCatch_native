// 更多菜单中的问题反馈入口。
(() => {
  const feedback = document.createElement('button');
  feedback.id = 'feedback';
  feedback.textContent = L('text0130');
  feedback.setAttribute('role', 'menuitem');
  document.querySelector('.compact-menu [data-target="about-toggle"]').before(feedback);
  feedback.onclick = () => {
    $('toolbar-more').click();
    api.feedback().catch((error) => notice(error.message));
  };
})();
