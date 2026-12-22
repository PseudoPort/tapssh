#!/bin/bash
# Makes this machine the server that the tests log in to: it installs OpenSSH
# and the programs that the tests start, and adds the user "tester".
#
# The Dockerfile runs this while it builds the image. Anywhere else, only run it
# on a machine you can throw away: "tester" has a password that anyone can read.
set -euo pipefail

if [ "${1:-}" != --throwaway ] || [ "$(id -u)" != 0 ]; then
  sed -n '2,6s/^# \{0,1\}//p' "$0" >&2
  echo 'Usage, as root: bash tests/setup.sh --throwaway' >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  dialog less nano openssh-server openssh-sftp-server openssl procps vim

id tester > /dev/null 2>&1 || useradd --create-home --shell /bin/bash tester
echo 'tester:Passw0rd-test' | chpasswd
getent group webteam > /dev/null || groupadd webteam
usermod --append --groups webteam tester

# A numbered prompt, such as `12$`, tells the tests when a command is done.
grep -q '^PS1=' /home/tester/.bashrc || echo "PS1='\\#\$ '" >> /home/tester/.bashrc
# No greeting after the login.
touch /home/tester/.hushlogin

# Recording who logged in fails in some containers, and then ends the login.
sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd

# In Docker, the rest comes from tests/run.sh and from Docker itself.
# The worker refuses to connect to localhost, so the tests use a made-up name.
grep -qw testbox /etc/hosts || echo '127.0.0.1 testbox' >> /etc/hosts || true
# A disk that is soon full, and a file that is a mount point.
mkdir -p /full-disk
{
  mountpoint -q /full-disk || mount -t tmpfs -o size=64k,mode=1777 tmpfs /full-disk
  mountpoint -q /etc/hostname || mount --bind /etc/hostname /etc/hostname
} 2> /dev/null || true
